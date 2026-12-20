import json
import boto3
import secrets
import time
import uuid

from decimal import Decimal
from boto3.dynamodb.conditions import Key, Attr
from boto3.dynamodb.types import TypeSerializer
from botocore.exceptions import ClientError

dynamodb = boto3.resource("dynamodb")
table = dynamodb.Table("BlanketRun")
client = boto3.client("dynamodb")
serializer = TypeSerializer()

# =====================================================
# COMMON HELPERS
# =====================================================

def decimal_converter(value):
    if isinstance(value, Decimal):
        return int(value) if value % 1 == 0 else float(value)
    raise TypeError


def response(status, data):
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json",
            "Access-Control-Allow-Headers": "content-type,authorization",
            "Access-Control-Allow-Origin": "https://blanketrun-f0a0mx.amplify.app",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
        },
        "body": json.dumps(data, default=decimal_converter)
    }


def error(status, message):
    return response(status, {"success": False, "message": message})


def get_identity(event):
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("jwt", {})
        .get("claims", {})
    )
    uid = claims.get("sub")
    if not uid:
        return None
    return {
        "userId": uid,
        "email": claims.get("email", ""),
        "name": claims.get("name", "")
    }


def get_profile(user_id):
    return table.get_item(
        Key={"pk": "USER#" + user_id, "sk": "PROFILE"}
    ).get("Item")


def get_user_context(event):
    identity = get_identity(event)
    if not identity:
        return None, error(401, "Authentication required.")
    profile = get_profile(identity["userId"])
    if not profile:
        return None, error(403, "Account profile not found. Request access first.")
    if profile.get("status") != "active":
        return None, error(403, "Your account is pending approval or inactive.")
    return {**identity, **profile, "role": profile.get("role")}, None


def require_role(user, roles):
    if user.get("role") not in roles:
        return error(403, "You do not have permission for this action.")
    return None


def parse_body(event):
    body = event.get("body", "{}")
    try:
        data = json.loads(body or "{}") if isinstance(body, str) else (body or {})
    except (json.JSONDecodeError, TypeError, ValueError):
        return None
    return data if isinstance(data, dict) else None


def load_board_items():
    items = []
    params = {"KeyConditionExpression": Key("pk").eq("BOARD")}
    while True:
        result = table.query(**params)
        items.extend(result.get("Items", []))
        if "LastEvaluatedKey" not in result:
            break
        params["ExclusiveStartKey"] = result["LastEvaluatedKey"]
    return items


def scan_user_profiles():
    """Admin-only account listing. Uses Scan because the existing table has no user-list GSI."""
    items = []
    params = {
        "FilterExpression": Attr("sk").eq("PROFILE") & Attr("pk").begins_with("USER#")
    }
    while True:
        result = table.scan(**params)
        items.extend(result.get("Items", []))
        if "LastEvaluatedKey" not in result:
            break
        params["ExclusiveStartKey"] = result["LastEvaluatedKey"]
    return items


def validate_quantities(blankets, jackets):
    return all(
        isinstance(v, int) and not isinstance(v, bool) and v >= 0
        for v in (blankets, jackets)
    )


def serialize_item(item):
    return {k: serializer.serialize(v) for k, v in item.items()}


# =====================================================
# ACTIVITY LOGS
# =====================================================

def log_activity(action, user=None, bundle_id=None, shelter_id=None,
                 point_id=None, details=None):
    """New logs include actor identity and role for private role-based feeds."""
    try:
        now = int(time.time())
        item = {
            "pk": "BOARD",
            "sk": "LOG#" + str(now) + "#" + secrets.token_hex(4),
            "action": action,
            "timestamp": now,
            "createdAt": time.strftime("%Y-%m-%d %H:%M:%S UTC", time.gmtime(now))
        }
        if user:
            item["actorUserId"] = user.get("userId", "")
            item["actorName"] = user.get("name") or user.get("email") or "User"
            item["actorRole"] = user.get("role", "")
            if user.get("pointId"):
                item["pointId"] = user["pointId"]
            if user.get("shelterId"):
                item["actorShelterId"] = user["shelterId"]
        if bundle_id:
            item["bundleId"] = bundle_id
        if shelter_id:
            item["shelterId"] = shelter_id
        if point_id:
            item["pointId"] = point_id
        if details:
            item["details"] = details
        table.put_item(Item=item)
    except Exception as exc:
        print("Activity log error:", str(exc))


def get_activity_logs(user, data):
    limit = data.get("limit", 50)
    if isinstance(limit, bool) or not isinstance(limit, int):
        limit = 50
    limit = max(1, min(limit, 100))
    result = table.query(
        KeyConditionExpression=Key("pk").eq("BOARD") & Key("sk").begins_with("LOG#"),
        ScanIndexForward=False,
        Limit=limit
    )
    return response(200, {"success": True, "logs": result.get("Items", [])})


def get_my_activity(user, data):
    limit = data.get("limit", 50)
    if isinstance(limit, bool) or not isinstance(limit, int):
        limit = 50
    limit = max(1, min(limit, 100))
    role = user.get("role")
    point_id = user.get("pointId")
    shelter_id = user.get("shelterId")
    logs = [x for x in load_board_items() if x.get("sk", "").startswith("LOG#")]

    if role == "volunteer":
        logs = [x for x in logs if x.get("actorUserId") == user["userId"]]
    elif role == "collection_point":
        logs = [
            x for x in logs
            if x.get("pointId") == point_id
            and (x.get("actorUserId") == user["userId"] or x.get("actorRole") == "collection_point")
        ]
    elif role == "shelter":
        logs = [
            x for x in logs
            if x.get("shelterId") == shelter_id
            or x.get("actorShelterId") == shelter_id
        ]
    else:
        return error(403, "This activity feed is not available for your role.")

    logs.sort(key=lambda x: x.get("timestamp", 0), reverse=True)
    return response(200, {"success": True, "logs": logs[:limit]})


# =====================================================
# BOARD / PROFILE / ACCESS APPROVAL
# =====================================================

def get_board():
    points, shelters, bundles = [], [], []
    for item in load_board_items():
        key = item.get("sk", "")
        if key.startswith("POINT#"):
            allowed = {
                "pk", "sk", "pointId", "name", "area", "address",
                "latitude", "longitude", "location", "description",
                "status", "blanketsAvailable", "jacketsAvailable", "createdAt"
            }
            points.append({k: v for k, v in item.items() if k in allowed})
        elif key.startswith("SHELTER#"):
            shelters.append({k: v for k, v in item.items() if k != "privateNotes"})
        elif key.startswith("BUNDLE#"):
            bundles.append({k: v for k, v in item.items() if k not in ["handoverCode", "claimedBySub"]})
    return response(200, {
        "success": True, "message": "BlanketRun board loaded successfully.",
        "points": points, "shelters": shelters, "bundles": bundles,
        "totalBundles": len(bundles)
    })


def get_my_profile(user):
    profile = get_profile(user["userId"])
    if not profile:
        return response(200, {"success": True, "registered": False,
                              "message": "Please request account access."})
    return response(200, {"success": True, "registered": True, "profile": profile})


def request_access(event, data):
    identity = get_identity(event)
    if not identity:
        return error(401, "Authentication required.")
    requested_role = data.get("requestedRole", "volunteer")
    if requested_role not in ["volunteer", "shelter", "collection_point"]:
        return error(400, "Invalid requested role.")
    if get_profile(identity["userId"]):
        return error(409, "An account profile already exists.")
    name = data.get("name", identity.get("name", ""))
    if not isinstance(name, str) or len(name.strip()) > 100:
        return error(400, "Invalid name.")
    profile = {
        "pk": "USER#" + identity["userId"], "sk": "PROFILE",
        "userId": identity["userId"], "email": identity.get("email", ""),
        "name": name.strip(), "role": "pending",
        "requestedRole": requested_role, "status": "pending",
        "createdAt": int(time.time())
    }
    if requested_role == "shelter" and data.get("shelterId"):
        profile["requestedShelterId"] = data["shelterId"]
    if requested_role == "collection_point" and data.get("pointId"):
        profile["requestedPointId"] = data["pointId"]
    try:
        table.put_item(Item=profile, ConditionExpression="attribute_not_exists(pk)")
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "An account profile already exists.")
    return response(201, {"success": True,
                          "message": "Access request submitted. Wait for admin approval."})


def get_pending_users():
    users = [x for x in scan_user_profiles() if x.get("status") == "pending"]
    users.sort(key=lambda x: x.get("createdAt", 0))
    return response(200, {"success": True, "users": users, "totalUsers": len(users)})


def get_approved_users():
    users = [x for x in scan_user_profiles() if x.get("status") == "active"]
    users.sort(key=lambda x: x.get("name", "").lower())
    return response(200, {"success": True, "users": users, "totalUsers": len(users)})


def set_user_role(data):
    target_id, role = data.get("userId"), data.get("role")
    status = data.get("status", "active")
    if not isinstance(target_id, str) or not target_id:
        return error(400, "User ID is required.")
    if role not in ["admin", "volunteer", "shelter", "collection_point"]:
        return error(400, "Invalid role.")
    if status not in ["active", "inactive", "rejected"]:
        return error(400, "Invalid account status.")
    updates = {"role": role if status == "active" else "pending",
               "status": status, "reviewedAt": int(time.time())}
    if status == "active":
        updates["approvedAt"] = int(time.time())
        if role == "shelter":
            sid = data.get("shelterId")
            if not isinstance(sid, str) or not sid:
                return error(400, "Shelter ID is required.")
            if not table.get_item(Key={"pk": "BOARD", "sk": "SHELTER#" + sid}).get("Item"):
                return error(404, "Selected shelter does not exist.")
            updates["shelterId"] = sid
        if role == "collection_point":
            pid = data.get("pointId")
            if not isinstance(pid, str) or not pid:
                return error(400, "Collection point ID is required.")
            if not table.get_item(Key={"pk": "BOARD", "sk": "POINT#" + pid}).get("Item"):
                return error(404, "Selected collection point does not exist.")
            updates["pointId"] = pid
    names = {"#" + k: k for k in updates}
    values = {":" + k: v for k, v in updates.items()}
    expression = "SET " + ", ".join("#" + k + " = :" + k for k in updates)
    try:
        table.update_item(
            Key={"pk": "USER#" + target_id, "sk": "PROFILE"},
            UpdateExpression=expression,
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
            ConditionExpression="attribute_exists(pk)"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "User profile not found.")
    return response(200, {"success": True, "message": "User account updated successfully."})


def reject_user(data):
    """Reject a pending account request. Only an admin may call this route."""
    target_id = data.get("userId")
    reason = data.get("rejectionReason", "")
    if not isinstance(target_id, str) or not target_id.strip():
        return error(400, "User ID is required.")
    if not isinstance(reason, str) or len(reason) > 500:
        return error(400, "Rejection reason must be 500 characters or fewer.")

    now = int(time.time())
    try:
        names = {"#status": "status"}
        values = {":rejected": "rejected", ":pending": "pending", ":now": now}
        update = "SET #status = :rejected, rejectedAt = :now"
        if reason.strip():
            update += ", rejectionReason = :reason"
            values[":reason"] = reason.strip()
        table.update_item(
            Key={"pk": "USER#" + target_id.strip(), "sk": "PROFILE"},
            UpdateExpression=update,
            ConditionExpression="attribute_exists(pk) AND #status = :pending",
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values
        )
        return response(200, {"success": True, "message": "Account request rejected."})
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "User profile was not found or is no longer pending.")



# =====================================================
# SUPPORT
# =====================================================

def submit_support_request(user, data):
    category, subject, description = data.get("category", ""), data.get("subject", ""), data.get("description", "")
    if category not in ["contact", "problem", "complaint"]:
        return error(400, "Invalid support category.")
    if not isinstance(subject, str) or not isinstance(description, str):
        return error(400, "Invalid subject or description.")
    subject, description = subject.strip(), description.strip()
    if not subject or not description:
        return error(400, "Subject and description are required.")
    if len(subject) > 120 or len(description) > 2000:
        return error(400, "Subject or description is too long.")
    rid, now = "SUP" + secrets.token_hex(5).upper(), int(time.time())
    item = {
        "pk": "BOARD", "sk": "SUPPORT#" + rid, "requestId": rid,
        "userId": user["userId"], "userName": user.get("name", ""),
        "userEmail": user.get("email", ""), "userRole": user.get("role", ""),
        "category": category, "subject": subject, "description": description,
        "status": "Pending", "createdAt": now
    }
    table.put_item(Item=item, ConditionExpression="attribute_not_exists(pk)")
    log_activity("SUPPORT_REQUEST_SUBMITTED", user=user,
                 details={"requestId": rid, "category": category})
    return response(201, {"success": True,
                          "message": "Your support request has been submitted.",
                          "requestId": rid, "status": "Pending"})


def get_my_support_requests(user):
    requests = [x for x in load_board_items()
                if x.get("sk", "").startswith("SUPPORT#") and x.get("userId") == user["userId"]]
    requests.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
    return response(200, {"success": True, "requests": requests, "totalRequests": len(requests)})


def get_all_support_requests():
    requests = [x for x in load_board_items() if x.get("sk", "").startswith("SUPPORT#")]
    requests.sort(key=lambda x: x.get("createdAt", 0), reverse=True)
    return response(200, {"success": True, "requests": requests, "totalRequests": len(requests)})


def update_support_request(data, admin_user):
    rid, status = data.get("requestId"), data.get("status")
    admin_response = data.get("adminResponse", "")
    if not isinstance(rid, str) or not rid:
        return error(400, "Request ID is required.")
    if status not in ["Pending", "Under Review", "In Progress", "Resolved", "Rejected"]:
        return error(400, "Invalid support request status.")
    if not isinstance(admin_response, str) or len(admin_response.strip()) > 2000:
        return error(400, "Invalid admin response.")
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "SUPPORT#" + rid},
            UpdateExpression="SET #status=:status, adminResponse=:answer, updatedAt=:now",
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={":status": status, ":answer": admin_response.strip(),
                                       ":now": int(time.time())},
            ConditionExpression="attribute_exists(pk)",
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Support request not found.")
    return response(200, {"success": True, "message": "Support request updated.",
                          "request": result["Attributes"]})


# =====================================================
# INVENTORY / BUNDLES
# =====================================================

def initialize_point_inventory(point_id):
    table.update_item(
        Key={"pk": "BOARD", "sk": "POINT#" + point_id},
        UpdateExpression="SET blanketsAvailable=if_not_exists(blanketsAvailable,:z), "
                         "jacketsAvailable=if_not_exists(jacketsAvailable,:z)",
        ConditionExpression="attribute_exists(pk)",
        ExpressionAttributeValues={":z": 0}
    )


def record_donation(user, data):
    if user.get("role") not in ["admin", "collection_point"]:
        return error(403, "Collection point permission required.")
    point_id = user.get("pointId") if user.get("role") == "collection_point" else data.get("pointId")
    blankets, jackets = data.get("blankets", 0), data.get("jackets", 0)
    if not isinstance(point_id, str) or not point_id:
        return error(400, "Collection point ID is required.")
    if not validate_quantities(blankets, jackets) or (blankets == 0 and jackets == 0):
        return error(400, "Enter valid non-negative donation quantities.")
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "POINT#" + point_id},
            UpdateExpression="SET blanketsAvailable=if_not_exists(blanketsAvailable,:z)+:b, "
                             "jacketsAvailable=if_not_exists(jacketsAvailable,:z)+:j",
            ConditionExpression="attribute_exists(pk)",
            ExpressionAttributeValues={":z": 0, ":b": blankets, ":j": jackets},
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Collection point not found.")
    log_activity("DONATION_RECORDED", user=user, point_id=point_id,
                 details={"blankets": blankets, "jackets": jackets})
    return response(200, {"success": True, "message": "Donation stock recorded.",
                          "inventory": {"pointId": point_id,
                                        "blanketsAvailable": result["Attributes"]["blanketsAvailable"],
                                        "jacketsAvailable": result["Attributes"]["jacketsAvailable"]}})


def get_point_inventory(user, data):
    point_id = user.get("pointId") if user.get("role") == "collection_point" else data.get("pointId")
    if user.get("role") not in ["admin", "collection_point"]:
        return error(403, "Permission denied.")
    if not isinstance(point_id, str) or not point_id:
        return error(400, "Collection point ID is required.")
    point = table.get_item(Key={"pk": "BOARD", "sk": "POINT#" + point_id}).get("Item")
    if not point:
        return error(404, "Collection point not found.")
    return response(200, {"success": True, "inventory": {
        "pointId": point_id, "name": point.get("name", ""), "area": point.get("area", ""),
        "blanketsAvailable": int(point.get("blanketsAvailable", 0)),
        "jacketsAvailable": int(point.get("jacketsAvailable", 0))
    }})


def create_bundle(user, data):
    if user.get("role") != "collection_point":
        return error(403, "Only approved collection points can create bundles.")
    point_id = user.get("pointId")
    if not isinstance(point_id, str) or not point_id:
        return error(403, "You are not assigned to a collection point.")
    blankets, jackets = data.get("blankets", 0), data.get("jackets", 0)
    if not validate_quantities(blankets, jackets) or (blankets == 0 and jackets == 0):
        return error(400, "Enter valid bundle quantities.")
    notes = data.get("notes", "")
    if not isinstance(notes, str) or len(notes.strip()) > 1000:
        return error(400, "Notes must be 1000 characters or fewer.")
    bid, now = str(uuid.uuid4()), int(time.time())
    bundle = {"pk": "BOARD", "sk": "BUNDLE#" + bid, "bundleId": bid,
              "pointId": point_id, "blankets": blankets, "jackets": jackets,
              "status": "available", "createdAt": now}
    if notes.strip():
        bundle["notes"] = notes.strip()
    try:
        initialize_point_inventory(point_id)
        client.transact_write_items(TransactItems=[
            {"Update": {"TableName": table.name,
                        "Key": {"pk": {"S": "BOARD"}, "sk": {"S": "POINT#" + point_id}},
                        "UpdateExpression": "SET #b=#b-:b, #j=#j-:j",
                        "ConditionExpression": "attribute_exists(pk) AND #b>=:b AND #j>=:j",
                        "ExpressionAttributeNames": {"#b": "blanketsAvailable", "#j": "jacketsAvailable"},
                        "ExpressionAttributeValues": {":b": serializer.serialize(Decimal(blankets)),
                                                      ":j": serializer.serialize(Decimal(jackets))}}},
            {"Put": {"TableName": table.name, "Item": serialize_item(bundle),
                     "ConditionExpression": "attribute_not_exists(pk)"}}
        ])
    except ClientError as exc:
        print("Bundle creation error:", str(exc))
        if exc.response.get("Error", {}).get("Code") in ["TransactionCanceledException", "ConditionalCheckFailedException"]:
            return error(409, "Bundle creation rejected. Check collection point stock.")
        raise
    log_activity("BUNDLE_CREATED", user=user, bundle_id=bid, point_id=point_id,
                 details={"blankets": blankets, "jackets": jackets})
    return response(201, {"success": True, "message": "Bundle created successfully.", "bundle": bundle})


def claim_bundle(user, data):
    if user.get("role") != "volunteer":
        return error(403, "Only approved volunteers can claim bundles.")
    bid, sid = data.get("bundleId"), data.get("shelterId")
    if not isinstance(bid, str) or not bid or not isinstance(sid, str) or not sid:
        return error(400, "Bundle ID and Shelter ID are required.")
    if not table.get_item(Key={"pk": "BOARD", "sk": "SHELTER#" + sid}).get("Item"):
        return error(404, "Shelter not found.")
    now, expiry = int(time.time()), int(time.time()) + 900
    code = str(secrets.randbelow(900000) + 100000)
    volunteer_name = user.get("name") or user.get("email") or "Volunteer"
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "BUNDLE#" + bid},
            UpdateExpression="SET #status=:claimed, claimedBy=:name, claimedBySub=:uid, "
                             "shelterId=:sid, claimedAt=:now, claimExpiresAt=:expiry, handoverCode=:code",
            ConditionExpression=Attr("status").eq("available"),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={":claimed": "claimed", ":name": volunteer_name,
                                       ":uid": user["userId"], ":sid": sid, ":now": now,
                                       ":expiry": expiry, ":code": code},
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Bundle already claimed or unavailable.")
    log_activity("BUNDLE_CLAIMED", user=user, bundle_id=bid, shelter_id=sid)
    safe = {k: v for k, v in result["Attributes"].items() if k != "handoverCode"}
    return response(200, {"success": True, "message": "Bundle claimed successfully.",
                          "bundle": safe, "claimExpiresAt": expiry})


def mark_picked_up(user, data):
    bid = data.get("bundleId")
    if not isinstance(bid, str) or not bid:
        return error(400, "Bundle ID is required.")
    now = int(time.time())
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "BUNDLE#" + bid},
            UpdateExpression="SET #status=:picked, pickedUpAt=:now",
            ConditionExpression=Attr("status").eq("claimed") &
                                Attr("claimedBySub").eq(user["userId"]) &
                                Attr("claimExpiresAt").gt(now),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={":picked": "picked_up", ":now": now},
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Pickup rejected. Check your claim and its expiry.")
    bundle = result["Attributes"]
    log_activity("BUNDLE_PICKED_UP", user=user, bundle_id=bid, shelter_id=bundle.get("shelterId"))
    return response(200, {"success": True, "message": "Bundle picked up successfully.",
                          "bundle": {k: v for k, v in bundle.items() if k != "handoverCode"}})


def release_claim(user, data):
    bid = data.get("bundleId")
    if not isinstance(bid, str) or not bid:
        return error(400, "Bundle ID is required.")
    key = {"pk": "BOARD", "sk": "BUNDLE#" + bid}
    bundle = table.get_item(Key=key, ConsistentRead=True).get("Item")
    if not bundle:
        return error(404, "Bundle not found.")
    if bundle.get("claimedBySub") != user["userId"]:
        return error(403, "Only the volunteer who claimed this bundle can cancel it.")
    status, now = bundle.get("status"), int(time.time())
    sid = bundle.get("shelterId")
    if status == "claimed":
        try:
            table.update_item(
                Key=key,
                UpdateExpression="SET #status=:available REMOVE claimedBy, claimedBySub, shelterId, claimedAt, claimExpiresAt, handoverCode",
                ConditionExpression="#status=:claimed AND claimedBySub=:uid",
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={":available": "available", ":claimed": "claimed", ":uid": user["userId"]}
            )
        except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
            return error(409, "The bundle status changed. Refresh and try again.")
        log_activity("BUNDLE_CLAIM_RELEASED", user=user, bundle_id=bid, shelter_id=sid)
        return response(200, {"success": True, "message": "Claim released. Bundle is available.",
                              "stockReturnedToInventory": False})
    if status == "picked_up":
        if data.get("itemsReturned") is not True:
            return error(400, "Confirm itemsReturned=true only after physically returning the items.")
        pid, blankets, jackets = bundle.get("pointId"), bundle.get("blankets", 0), bundle.get("jackets", 0)
        if not isinstance(pid, str) or not pid or not validate_quantities(blankets, jackets):
            return error(409, "Bundle or originating point data is invalid.")
        try:
            client.transact_write_items(TransactItems=[
                {"Update": {"TableName": table.name,
                            "Key": {"pk": {"S": "BOARD"}, "sk": {"S": "BUNDLE#" + bid}},
                            "UpdateExpression": "SET #status=:cancelled, cancelledAt=:now, cancellationReason=:reason REMOVE claimedBy, claimedBySub, shelterId, claimedAt, claimExpiresAt, handoverCode",
                            "ConditionExpression": "#status=:picked AND claimedBySub=:uid",
                            "ExpressionAttributeNames": {"#status": "status"},
                            "ExpressionAttributeValues": {":cancelled": {"S": "cancelled"}, ":picked": {"S": "picked_up"},
                                                          ":now": {"N": str(now)}, ":reason": {"S": "volunteer_cancelled_after_pickup"},
                                                          ":uid": {"S": user["userId"]}}}},
                {"Update": {"TableName": table.name,
                            "Key": {"pk": {"S": "BOARD"}, "sk": {"S": "POINT#" + pid}},
                            "UpdateExpression": "SET blanketsAvailable=if_not_exists(blanketsAvailable,:z)+:b, jacketsAvailable=if_not_exists(jacketsAvailable,:z)+:j",
                            "ConditionExpression": "attribute_exists(pk)",
                            "ExpressionAttributeValues": {":z": {"N": "0"}, ":b": {"N": str(blankets)}, ":j": {"N": str(jackets)}}}}
            ])
        except ClientError as exc:
            print("Cancellation transaction error:", str(exc))
            if exc.response.get("Error", {}).get("Code") in ["TransactionCanceledException", "ConditionalCheckFailedException"]:
                return error(409, "Cancellation could not be completed; bundle may have changed.")
            raise
        log_activity("BUNDLE_CANCELLED_AFTER_PICKUP_STOCK_RETURNED", user=user, bundle_id=bid,
                     shelter_id=sid, point_id=pid,
                     details={"blanketsReturned": blankets, "jacketsReturned": jackets})
        return response(200, {"success": True, "message": "Bundle cancelled and stock returned.",
                              "stockReturnedToInventory": True,
                              "returnedStock": {"pointId": pid, "blankets": blankets, "jackets": jackets}})
    return error(409, "Only claimed or picked-up bundles can be cancelled.")


def mark_delivered(user, data):
    bid, code = data.get("bundleId"), str(data.get("handoverCode", ""))
    if not isinstance(bid, str) or not bid or not code:
        return error(400, "Bundle ID and handover code are required.")
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "BUNDLE#" + bid},
            UpdateExpression="SET #status=:delivered, deliveredAt=:now",
            ConditionExpression=Attr("status").eq("picked_up") &
                                Attr("claimedBySub").eq(user["userId"]) &
                                Attr("handoverCode").eq(code),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={":delivered": "delivered", ":now": int(time.time())},
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Delivery rejected. Check volunteer, code and bundle status.")
    bundle = result["Attributes"]
    log_activity("BUNDLE_DELIVERED", user=user, bundle_id=bid, shelter_id=bundle.get("shelterId"))
    return response(200, {"success": True, "message": "Delivery verified successfully.",
                          "bundle": {k: v for k, v in bundle.items() if k != "handoverCode"}})


# =====================================================
# SHELTER / HISTORY
# =====================================================

def get_shelter(user, data):
    sid = data.get("shelterId")
    if not isinstance(sid, str) or not sid:
        return error(400, "Shelter ID is required.")
    items = load_board_items()
    shelter = next((x for x in items if x.get("sk") == "SHELTER#" + sid), None)
    if not shelter:
        return error(404, "Shelter not found.")
    incoming, delivered = [], []
    shelter_can_verify = user.get("role") == "shelter" and user.get("shelterId") == sid
    for item in items:
        if item.get("shelterId") == sid and item.get("sk", "").startswith("BUNDLE#"):
            safe = {k: v for k, v in item.items()
                    if k != "claimedBySub" and (k != "handoverCode" or shelter_can_verify)}
            if item.get("status") in ["claimed", "picked_up"]:
                incoming.append(safe)
            elif item.get("status") == "delivered":
                delivered.append(safe)
    need_b, need_j = int(shelter.get("needBlankets", 0)), int(shelter.get("needJackets", 0))
    db = sum(int(x.get("blankets", 0)) for x in delivered)
    dj = sum(int(x.get("jackets", 0)) for x in delivered)
    ib = sum(int(x.get("blankets", 0)) for x in incoming)
    ij = sum(int(x.get("jackets", 0)) for x in incoming)
    rb, rj = max(0, need_b-db), max(0, need_j-dj)
    return response(200, {
        "success": True, "shelter": {k: v for k, v in shelter.items() if k != "privateNotes"},
        "incomingDonations": incoming, "deliveredDonations": delivered,
        "summary": {"requiredBlankets": need_b, "requiredJackets": need_j,
                    "deliveredBlankets": db, "deliveredJackets": dj,
                    "incomingBlankets": ib, "incomingJackets": ij,
                    "remainingBlankets": rb, "remainingJackets": rj,
                    "unallocatedBlankets": max(0, rb-ib), "unallocatedJackets": max(0, rj-ij)}
    })


def update_need(user, data):
    sid = data.get("shelterId")
    if not isinstance(sid, str) or not sid:
        return error(400, "Shelter ID is required.")
    allowed, updates = ["needBlankets", "needJackets", "people", "urgent"], {}
    for field in allowed:
        if field not in data:
            continue
        value = data[field]
        if field == "urgent":
            if not isinstance(value, bool):
                return error(400, "Urgent must be true or false.")
        elif isinstance(value, bool) or not isinstance(value, int) or value < 0:
            return error(400, field + " must be a non-negative integer.")
        updates[field] = value
    if not updates:
        return error(400, "No valid fields supplied.")
    try:
        result = table.update_item(
            Key={"pk": "BOARD", "sk": "SHELTER#" + sid},
            UpdateExpression="SET " + ", ".join("#"+k+"=:"+k for k in updates),
            ExpressionAttributeNames={"#"+k: k for k in updates},
            ExpressionAttributeValues={":"+k: v for k, v in updates.items()},
            ConditionExpression="attribute_exists(pk)", ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Shelter not found.")
    log_activity("SHELTER_REQUIREMENTS_UPDATED", user=user, shelter_id=sid, details=updates)
    return response(200, {"success": True, "message": "Shelter requirements updated.",
                          "updatedShelter": result["Attributes"]})


def get_donation_history(user, data):
    if user.get("role") not in ["admin", "collection_point"]:
        return error(403, "Permission denied.")
    pid = user.get("pointId") if user.get("role") == "collection_point" else data.get("pointId")
    if not pid:
        return error(400, "Collection point ID is required.")
    logs = [x for x in load_board_items()
            if x.get("sk", "").startswith("LOG#")
            and x.get("action") == "DONATION_RECORDED"
            and x.get("pointId") == pid]
    logs.sort(key=lambda x: x.get("timestamp", 0), reverse=True)
    return response(200, {"success": True, "history": logs, "total": len(logs)})


def get_delivery_history(user, data):
    role = user.get("role")
    items = [x for x in load_board_items() if x.get("sk", "").startswith("BUNDLE#")]
    if role == "volunteer":
        items = [x for x in items if x.get("claimedBySub") == user["userId"]]
    elif role == "shelter":
        items = [x for x in items if x.get("shelterId") == user.get("shelterId")]
    elif role == "admin":
        pass
    else:
        return error(403, "Permission denied.")
    items.sort(key=lambda x: x.get("deliveredAt", x.get("createdAt", 0)), reverse=True)
    safe = [{k: v for k, v in x.items() if k not in ["handoverCode", "claimedBySub"]}
            for x in items]
    return response(200, {"success": True, "history": safe, "total": len(safe)})


# =====================================================
# DASHBOARD STATS / SMART MATCHING
# =====================================================

def get_stats():
    items = load_board_items()
    points = [x for x in items if x.get("sk", "").startswith("POINT#")]
    shelters = [x for x in items if x.get("sk", "").startswith("SHELTER#")]
    bundles = [x for x in items if x.get("sk", "").startswith("BUNDLE#")]
    delivered = [x for x in bundles if x.get("status") == "delivered"]
    stats = {
        "totalBundles": len(bundles),
        "availableBundles": sum(x.get("status") == "available" for x in bundles),
        "claimedBundles": sum(x.get("status") == "claimed" for x in bundles),
        "pickedUpBundles": sum(x.get("status") == "picked_up" for x in bundles),
        "deliveredBundles": len(delivered),
        "totalCollectionPoints": len(points), "totalShelters": len(shelters),
        "urgentShelters": sum(x.get("urgent") is True for x in shelters),
        "totalBlanketsDelivered": sum(int(x.get("blankets", 0)) for x in delivered),
        "totalJacketsDelivered": sum(int(x.get("jackets", 0)) for x in delivered),
        "totalBlanketsRequired": sum(int(x.get("needBlankets", 0)) for x in shelters),
        "totalJacketsRequired": sum(int(x.get("needJackets", 0)) for x in shelters),
        "totalBlanketsAvailableAtPoints": sum(int(x.get("blanketsAvailable", 0)) for x in points),
        "totalJacketsAvailableAtPoints": sum(int(x.get("jacketsAvailable", 0)) for x in points)
    }
    return response(200, {"success": True, "statistics": stats})


def get_matches():
    items = load_board_items()
    shelters = [x for x in items if x.get("sk", "").startswith("SHELTER#")]
    bundles = [x for x in items if x.get("sk", "").startswith("BUNDLE#") and x.get("status") == "available"]
    needs = {}
    for shelter in shelters:
        sid = shelter["sk"].replace("SHELTER#", "")
        db = dj = ib = ij = 0
        for b in items:
            if b.get("shelterId") != sid:
                continue
            if b.get("status") == "delivered":
                db += int(b.get("blankets", 0)); dj += int(b.get("jackets", 0))
            elif b.get("status") in ["claimed", "picked_up"]:
                ib += int(b.get("blankets", 0)); ij += int(b.get("jackets", 0))
        needs[sid] = {"name": shelter.get("name", sid), "area": shelter.get("area", "Unknown"),
                      "urgent": shelter.get("urgent", False),
                      "blankets": max(0, int(shelter.get("needBlankets", 0))-db-ib),
                      "jackets": max(0, int(shelter.get("needJackets", 0))-dj-ij)}
    recommendations = []
    bundles.sort(key=lambda x: x.get("sk", ""))
    for bundle in bundles:
        bb, bj, best, best_score = int(bundle.get("blankets", 0)), int(bundle.get("jackets", 0)), None, -1
        for sid, need in needs.items():
            mb, mj = min(bb, need["blankets"]), min(bj, need["jackets"])
            if mb == 0 and mj == 0:
                continue
            coverage = []
            if bb > 0 and need["blankets"] > 0: coverage.append(mb / need["blankets"])
            if bj > 0 and need["jackets"] > 0: coverage.append(mj / need["jackets"])
            score = (100 if need["urgent"] else 0) + (sum(coverage)/len(coverage)*100)
            if score > best_score:
                best_score = score
                best = {"shelterId": sid, "name": need["name"], "area": need["area"],
                        "urgent": need["urgent"], "blankets": mb, "jackets": mj}
        if best:
            recommendations.append({
                "bundleId": bundle["sk"].replace("BUNDLE#", ""), "shelterId": best["shelterId"],
                "recommendedShelter": best["name"], "area": best["area"],
                "priority": "HIGH" if best["urgent"] else "MEDIUM", "score": round(best_score, 2),
                "recommendedQuantities": {"blankets": best["blankets"], "jackets": best["jackets"]}
            })
            needs[best["shelterId"]]["blankets"] -= best["blankets"]
            needs[best["shelterId"]]["jackets"] -= best["jackets"]
    return response(200, {"success": True, "totalAvailableBundles": len(bundles),
                          "totalRecommendations": len(recommendations),
                          "unmatchedBundles": len(bundles)-len(recommendations),
                          "recommendations": recommendations})


# =====================================================
# MAIN HANDLER
# =====================================================

def lambda_handler(event, context):
    try:
        method = event.get("requestContext", {}).get("http", {}).get("method", "GET")
        if method == "OPTIONS":
            return response(200, {"success": True, "message": "CORS preflight successful"})

        identity = get_identity(event)
        if not identity:
            return error(401, "Authentication required.")

        if method == "GET":
            query = event.get("queryStringParameters") or {}
            action = query.get("action", "getBoard")
            user, auth_error = get_user_context(event)
            if auth_error:
                return auth_error
            role = user.get("role")
            if action == "getBoard": return get_board()
            if action == "getStats":
                denied = require_role(user, ["admin"])
                return denied or get_stats()
            if action == "getActivityLogs":
                denied = require_role(user, ["admin"])
                return denied or get_activity_logs(user, query)
            if action == "getMyActivity": return get_my_activity(user, query)
            if action == "getPendingUsers":
                denied = require_role(user, ["admin"])
                return denied or get_pending_users()
            if action == "getApprovedUsers":
                denied = require_role(user, ["admin"])
                return denied or get_approved_users()
            if action == "getPointInventory": return get_point_inventory(user, query)
            if action == "getShelter":
                sid = query.get("shelterId")
                if role == "shelter" and sid != user.get("shelterId"):
                    return error(403, "You can only view your assigned shelter.")
                if role not in ["shelter", "admin", "volunteer"]:
                    return error(403, "Permission denied.")
                return get_shelter(user, query)
            if action == "getMySupportRequests": return get_my_support_requests(user)
            if action == "getAllSupportRequests":
                denied = require_role(user, ["admin"])
                return denied or get_all_support_requests()
            if action == "getDonationHistory": return get_donation_history(user, query)
            if action == "getDeliveryHistory": return get_delivery_history(user, query)
            return error(400, "Invalid action.")

        data = parse_body(event)
        if data is None:
            return error(400, "Request body must be a valid JSON object.")
        action = data.get("action")

        if action == "requestAccess": return request_access(event, data)
        if action == "getMyProfile": return get_my_profile(identity)

        user, auth_error = get_user_context(event)
        if auth_error:
            return auth_error
        role = user.get("role")

        if action == "setUserRole" or action == "approveUser":
            denied = require_role(user, ["admin"])
            return denied or set_user_role(data)
        if action == "rejectUser":
            denied = require_role(user, ["admin"])
            return denied or reject_user(data)
        if action == "getPendingUsers":
            denied = require_role(user, ["admin"])
            return denied or get_pending_users()
        if action == "getApprovedUsers":
            denied = require_role(user, ["admin"])
            return denied or get_approved_users()
        if action == "getStats":
            denied = require_role(user, ["admin"])
            return denied or get_stats()
        if action == "getActivityLogs":
            denied = require_role(user, ["admin"])
            return denied or get_activity_logs(user, data)
        if action == "getMyActivity": return get_my_activity(user, data)
        if action == "submitSupportRequest": return submit_support_request(user, data)
        if action == "getMySupportRequests": return get_my_support_requests(user)
        if action == "getAllSupportRequests":
            denied = require_role(user, ["admin"])
            return denied or get_all_support_requests()
        if action == "updateSupportRequest":
            denied = require_role(user, ["admin"])
            return denied or update_support_request(data, user)
        if action == "getBoard": return get_board()
        if action == "recordDonation": return record_donation(user, data)
        if action == "getPointInventory": return get_point_inventory(user, data)
        if action == "getDonationHistory": return get_donation_history(user, data)
        if action == "getDeliveryHistory": return get_delivery_history(user, data)
        if action == "claimBundle": return claim_bundle(user, data)
        if action == "markPickedUp":
            denied = require_role(user, ["volunteer"])
            return denied or mark_picked_up(user, data)
        if action == "releaseClaim":
            denied = require_role(user, ["volunteer"])
            return denied or release_claim(user, data)
        if action == "markDelivered":
            denied = require_role(user, ["volunteer"])
            return denied or mark_delivered(user, data)
        if action == "getMatches":
            denied = require_role(user, ["volunteer", "admin"])
            return denied or get_matches()
        if action == "getShelter":
            sid = data.get("shelterId")
            if role == "shelter" and sid != user.get("shelterId"):
                return error(403, "You can only view your assigned shelter.")
            if role not in ["shelter", "admin", "volunteer"]:
                return error(403, "Permission denied.")
            return get_shelter(user, data)
        if action == "updateNeed":
            sid = data.get("shelterId")
            if role == "shelter" and sid != user.get("shelterId"):
                return error(403, "You can only update your assigned shelter.")
            if role not in ["shelter", "admin"]:
                return error(403, "Permission denied.")
            return update_need(user, data)
        if action == "createBundle": return create_bundle(user, data)
        return error(400, "Invalid action.")

    except ClientError as exc:
        code = exc.response.get("Error", {}).get("Code", "")
        if code == "ConditionalCheckFailedException":
            return error(409, "The requested change could not be completed.")
        print("AWS error:", str(exc))
        return error(500, "A database operation failed.")
    except Exception as exc:
        print("Backend error:", str(exc))
        return error(500, "An unexpected backend error occurred.")
