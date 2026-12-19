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
# RESPONSE HELPERS
# =====================================================

def decimal_converter(obj):
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    raise TypeError


def response(status, data):
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json",
            "Access-Control-Allow-Headers": "content-type,authorization",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
        },
        "body": json.dumps(data, default=decimal_converter)
    }


def error(status, message):
    return response(status, {
        "success": False,
        "message": message
    })


# =====================================================
# AUTHENTICATION
# =====================================================

def get_identity(event):
    claims = (
        event.get("requestContext", {})
        .get("authorizer", {})
        .get("jwt", {})
        .get("claims", {})
    )

    user_id = claims.get("sub")

    if not user_id:
        return None

    return {
        "userId": user_id,
        "email": claims.get("email", ""),
        "name": claims.get("name", "")
    }


def get_profile(user_id):
    result = table.get_item(
        Key={
            "pk": "USER#" + user_id,
            "sk": "PROFILE"
        }
    )
    return result.get("Item")


def get_user_context(event):
    identity = get_identity(event)

    if not identity:
        return None, error(401, "Authentication required.")

    profile = get_profile(identity["userId"])

    if not profile:
        return None, error(
            403,
            "Account profile not found. Request access first."
        )

    if profile.get("status") != "active":
        return None, error(
            403,
            "Your account is pending approval or inactive."
        )

    return {
        **identity,
        **profile,
        "role": profile.get("role")
    }, None


def require_role(user, allowed_roles):
    if user.get("role") not in allowed_roles:
        return error(403, "You do not have permission for this action.")
    return None


# =====================================================
# ACTIVITY LOGS
# =====================================================

def log_activity(
    action,
    bundle_id=None,
    volunteer_name=None,
    shelter_id=None,
    details=None
):
    try:
        now = int(time.time())

        item = {
            "pk": "BOARD",
            "sk": "LOG#" + str(now) + "#" + secrets.token_hex(4),
            "action": action,
            "timestamp": now,
            "createdAt": time.strftime(
                "%Y-%m-%d %H:%M:%S UTC",
                time.gmtime(now)
            )
        }

        if bundle_id:
            item["bundleId"] = bundle_id

        if volunteer_name:
            item["volunteerName"] = volunteer_name

        if shelter_id:
            item["shelterId"] = shelter_id

        if details:
            item["details"] = details

        table.put_item(Item=item)

    except Exception as e:
        print("Activity log error:", str(e))


def get_activity_logs(data):
    limit = data.get("limit", 50)

    if isinstance(limit, bool) or not isinstance(limit, int):
        limit = 50

    limit = max(1, min(limit, 100))

    result = table.query(
        KeyConditionExpression=(
            Key("pk").eq("BOARD") &
            Key("sk").begins_with("LOG#")
        ),
        ScanIndexForward=False,
        Limit=limit
    )

    return response(200, {
        "success": True,
        "logs": result.get("Items", [])
    })


# =====================================================
# BOARD DATA
# =====================================================

def load_board_items():
    items = []

    params = {
        "KeyConditionExpression": Key("pk").eq("BOARD")
    }

    while True:
        result = table.query(**params)
        items.extend(result.get("Items", []))

        if "LastEvaluatedKey" not in result:
            break

        params["ExclusiveStartKey"] = result["LastEvaluatedKey"]

    return items


def get_board():
    items = load_board_items()

    points = []
    shelters = []
    bundles = []

    for item in items:
        key = item.get("sk", "")

        if key.startswith("POINT#"):
            # Only publish fields needed by the public board. Never expose
            # arbitrary/private fields stored on a collection-point record.
            public_fields = {
                "pk", "sk", "pointId", "name", "area", "address",
                "latitude", "longitude", "location", "description",
                "status", "blanketsAvailable", "jacketsAvailable",
                "createdAt"
            }
            points.append({k: v for k, v in item.items() if k in public_fields})

        elif key.startswith("SHELTER#"):
            shelters.append({
                k: v for k, v in item.items()
                if k != "privateNotes"
            })

        elif key.startswith("BUNDLE#"):
            bundles.append({
                k: v for k, v in item.items()
                if k not in ["handoverCode", "claimedBySub"]
            })

    return response(200, {
        "success": True,
        "message": "BlanketRun board loaded successfully.",
        "points": points,
        "shelters": shelters,
        "bundles": bundles,
        "totalBundles": len(bundles)
    })


# =====================================================
# USER PROFILE AND ACCESS
# =====================================================

def get_my_profile(user):
    profile = get_profile(user["userId"])

    if not profile:
        return response(200, {
            "success": True,
            "registered": False,
            "message": "Please request account access."
        })

    return response(200, {
        "success": True,
        "registered": True,
        "profile": profile
    })


def request_access(event, data):
    identity = get_identity(event)

    if not identity:
        return error(401, "Authentication required.")

    requested_role = data.get("requestedRole", "volunteer")

    allowed = ["volunteer", "shelter", "collection_point"]

    if requested_role not in allowed:
        return error(400, "Invalid requested role.")

    user_id = identity["userId"]

    existing = get_profile(user_id)

    if existing:
        return error(409, "An account profile already exists.")

    name = data.get("name", identity.get("name", ""))

    if not isinstance(name, str) or len(name.strip()) > 100:
        return error(400, "Invalid name.")

    profile = {
        "pk": "USER#" + user_id,
        "sk": "PROFILE",
        "userId": user_id,
        "email": identity.get("email", ""),
        "name": name.strip(),
        "role": "pending",
        "requestedRole": requested_role,
        "status": "pending",
        "createdAt": int(time.time())
    }

    if requested_role == "shelter" and data.get("shelterId"):
        profile["requestedShelterId"] = data["shelterId"]

    if requested_role == "collection_point" and data.get("pointId"):
        profile["requestedPointId"] = data["pointId"]

    try:
        table.put_item(
            Item=profile,
            ConditionExpression="attribute_not_exists(pk)"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "An account profile already exists.")

    return response(201, {
        "success": True,
        "message": "Access request submitted. Wait for admin approval."
    })


def set_user_role(data):
    target_id = data.get("userId")
    role = data.get("role")
    status = data.get("status", "active")

    if not isinstance(target_id, str) or not target_id:
        return error(400, "User ID is required.")

    allowed_roles = [
        "admin",
        "volunteer",
        "shelter",
        "collection_point"
    ]

    if role not in allowed_roles:
        return error(400, "Invalid role.")

    if status not in ["active", "inactive"]:
        return error(400, "Invalid account status.")

    updates = {
        "role": role,
        "status": status,
        "approvedAt": int(time.time())
    }

    if role == "shelter":
        shelter_id = data.get("shelterId")

        if not isinstance(shelter_id, str) or not shelter_id:
            return error(400, "Shelter ID is required.")

        updates["shelterId"] = shelter_id

    if role == "collection_point":
        point_id = data.get("pointId")

        if not isinstance(point_id, str) or not point_id:
            return error(400, "Collection point ID is required.")

        updates["pointId"] = point_id

    expression = "SET " + ", ".join(
        "#" + key + " = :" + key for key in updates
    )

    names = {"#" + key: key for key in updates}
    values = {":" + key: value for key, value in updates.items()}

    try:
        table.update_item(
            Key={
                "pk": "USER#" + target_id,
                "sk": "PROFILE"
            },
            UpdateExpression=expression,
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
            ConditionExpression="attribute_exists(pk)"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "User profile not found.")

    return response(200, {
        "success": True,
        "message": "User role updated successfully."
    })


# =====================================================
# CLAIM BUNDLE
# =====================================================

def claim_bundle(user, data):
    if user.get("role") != "volunteer":
        return error(403, "Only approved volunteers can claim bundles.")

    bundle_id = data.get("bundleId")
    shelter_id = data.get("shelterId")

    if not isinstance(bundle_id, str) or not bundle_id:
        return error(400, "Bundle ID is required.")

    if not isinstance(shelter_id, str) or not shelter_id:
        return error(400, "Shelter ID is required.")

    shelter = table.get_item(
        Key={
            "pk": "BOARD",
            "sk": "SHELTER#" + shelter_id
        }
    ).get("Item")

    if not shelter:
        return error(404, "Shelter not found.")

    now = int(time.time())
    expiry = now + 900

    handover_code = str(secrets.randbelow(900000) + 100000)

    volunteer_name = (
        user.get("name") or user.get("email") or "Volunteer"
    )

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :claimed, "
                "claimedBy = :name, "
                "claimedBySub = :uid, "
                "shelterId = :shelter, "
                "claimedAt = :time, "
                "claimExpiresAt = :expiry, "
                "handoverCode = :code"
            ),
            ConditionExpression=Attr("status").eq("available"),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":claimed": "claimed",
                ":name": volunteer_name,
                ":uid": user["userId"],
                ":shelter": shelter_id,
                ":time": now,
                ":expiry": expiry,
                ":code": handover_code
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            "BUNDLE_CLAIMED",
            bundle_id,
            volunteer_name,
            shelter_id
        )

        safe_bundle = {
            k: v for k, v in result["Attributes"].items()
            if k != "handoverCode"
        }

        return response(200, {
            "success": True,
            "message": "Bundle claimed successfully.",
            "bundle": safe_bundle,
            "claimExpiresAt": expiry
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Bundle already claimed or unavailable.")


# =====================================================
# PICKUP
# =====================================================

def mark_picked_up(user, data):
    bundle_id = data.get("bundleId")

    if not isinstance(bundle_id, str) or not bundle_id:
        return error(400, "Bundle ID is required.")

    now = int(time.time())

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression="SET #status = :picked, pickedUpAt = :time",
            ConditionExpression=(
                Attr("status").eq("claimed") &
                Attr("claimedBySub").eq(user["userId"]) &
                Attr("claimExpiresAt").gt(now)
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":picked": "picked_up",
                ":time": now
            },
            ReturnValues="ALL_NEW"
        )

        bundle = result["Attributes"]

        log_activity(
            "BUNDLE_PICKED_UP",
            bundle_id,
            user.get("name"),
            bundle.get("shelterId")
        )

        safe = {
            k: v for k, v in bundle.items()
            if k != "handoverCode"
        }

        return response(200, {
            "success": True,
            "message": "Bundle picked up successfully.",
            "bundle": safe
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Pickup rejected. Check your claim and its expiry.")


# =====================================================
# RELEASE CLAIM
# =====================================================

def release_claim(user, data):
    """Release an unpicked claim, or cancel a picked-up bundle.

    A claim that has not been picked up returns to the available-bundle pool;
    its stock is not added again because the bundle still exists.
    A picked-up bundle is cancelled and its quantities are atomically returned
    to the originating collection point's inventory.
    """
    bundle_id = data.get("bundleId")

    if not isinstance(bundle_id, str) or not bundle_id:
        return error(400, "Bundle ID is required.")

    key = {"pk": "BOARD", "sk": "BUNDLE#" + bundle_id}
    bundle = table.get_item(Key=key, ConsistentRead=True).get("Item")

    if not bundle:
        return error(404, "Bundle not found.")

    if bundle.get("claimedBySub") != user["userId"]:
        return error(403, "Only the volunteer who claimed this bundle can cancel it.")

    status = bundle.get("status")
    now = int(time.time())
    volunteer_name = user.get("name") or user.get("email") or "Volunteer"
    shelter_id = bundle.get("shelterId")

    if status == "claimed":
        try:
            table.update_item(
                Key=key,
                UpdateExpression=(
                    "SET #status = :available "
                    "REMOVE claimedBy, claimedBySub, shelterId, "
                    "claimedAt, claimExpiresAt, handoverCode"
                ),
                ConditionExpression=(
                    "#status = :claimed AND claimedBySub = :uid"
                ),
                ExpressionAttributeNames={"#status": "status"},
                ExpressionAttributeValues={
                    ":available": "available",
                    ":claimed": "claimed",
                    ":uid": user["userId"]
                }
            )
        except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
            return error(409, "The bundle status changed. Refresh and try again.")

        log_activity(
            "BUNDLE_CLAIM_RELEASED",
            bundle_id,
            volunteer_name,
            shelter_id
        )
        return response(200, {
            "success": True,
            "message": "Claim released. The bundle is available for another volunteer.",
            "stockReturnedToInventory": False
        })

    if status == "picked_up":
        # Prevent inventory inflation: volunteer must confirm the physical
        # items have actually been returned to the originating collection point.
        if data.get("itemsReturned") is not True:
            return error(
                400,
                "Confirm itemsReturned=true only after physically returning the items to the collection point."
            )

        point_id = bundle.get("pointId")
        blankets = bundle.get("blankets", 0)
        jackets = bundle.get("jackets", 0)

        if not isinstance(point_id, str) or not point_id:
            return error(409, "This bundle has no valid originating collection point. Contact an administrator.")

        if not validate_quantities(blankets, jackets):
            return error(409, "Bundle quantities are invalid. Contact an administrator.")

        try:
            # One DynamoDB transaction guarantees the bundle is cancelled
            # exactly once and its stock is restored exactly once.
            client.transact_write_items(
                TransactItems=[
                    {
                        "Update": {
                            "TableName": table.name,
                            "Key": {
                                "pk": {"S": "BOARD"},
                                "sk": {"S": "BUNDLE#" + bundle_id}
                            },
                            "UpdateExpression": (
                                "SET #status = :cancelled, cancelledAt = :now, "
                                "cancellationReason = :reason "
                                "REMOVE claimedBy, claimedBySub, shelterId, "
                                "claimedAt, claimExpiresAt, handoverCode"
                            ),
                            "ConditionExpression": (
                                "#status = :picked AND claimedBySub = :uid"
                            ),
                            "ExpressionAttributeNames": {"#status": "status"},
                            "ExpressionAttributeValues": {
                                ":cancelled": {"S": "cancelled"},
                                ":picked": {"S": "picked_up"},
                                ":now": {"N": str(now)},
                                ":reason": {"S": "volunteer_cancelled_after_pickup"},
                                ":uid": {"S": user["userId"]}
                            }
                        }
                    },
                    {
                        "Update": {
                            "TableName": table.name,
                            "Key": {
                                "pk": {"S": "BOARD"},
                                "sk": {"S": "POINT#" + point_id}
                            },
                            "UpdateExpression": (
                                "SET blanketsAvailable = if_not_exists(blanketsAvailable, :zero) + :blankets, "
                                "jacketsAvailable = if_not_exists(jacketsAvailable, :zero) + :jackets"
                            ),
                            "ConditionExpression": "attribute_exists(pk)",
                            "ExpressionAttributeValues": {
                                ":zero": {"N": "0"},
                                ":blankets": {"N": str(blankets)},
                                ":jackets": {"N": str(jackets)}
                            }
                        }
                    }
                ]
            )
        except ClientError as e:
            code = e.response.get("Error", {}).get("Code", "")
            print("Bundle cancellation transaction error:", str(e))
            if code in ("TransactionCanceledException", "ConditionalCheckFailedException"):
                return error(409, "Cancellation could not be completed. The bundle may already have changed status.")
            raise

        log_activity(
            "BUNDLE_CANCELLED_AFTER_PICKUP_STOCK_RETURNED",
            bundle_id,
            volunteer_name,
            shelter_id,
            details={
                "pointId": point_id,
                "blanketsReturned": blankets,
                "jacketsReturned": jackets
            }
        )
        return response(200, {
            "success": True,
            "message": "Bundle cancelled. Items have been returned to collection-point inventory.",
            "stockReturnedToInventory": True,
            "returnedStock": {
                "pointId": point_id,
                "blankets": blankets,
                "jackets": jackets
            }
        })

    return error(409, "Only claimed or picked-up bundles can be cancelled.")


# =====================================================
# DELIVERY
# =====================================================

def mark_delivered(user, data):
    bundle_id = data.get("bundleId")
    handover_code = str(data.get("handoverCode", ""))

    if not isinstance(bundle_id, str) or not bundle_id:
        return error(400, "Bundle ID is required.")

    if not handover_code:
        return error(400, "Handover code is required.")

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :delivered, deliveredAt = :time "
                "REMOVE handoverCode"
            ),
            ConditionExpression=(
                Attr("status").eq("picked_up") &
                Attr("claimedBySub").eq(user["userId"]) &
                Attr("handoverCode").eq(handover_code)
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":delivered": "delivered",
                ":time": int(time.time())
            },
            ReturnValues="ALL_NEW"
        )

        bundle = result["Attributes"]

        log_activity(
            "BUNDLE_DELIVERED",
            bundle_id,
            user.get("name"),
            bundle.get("shelterId")
        )

        safe = {
            k: v for k, v in bundle.items()
            if k != "handoverCode"
        }

        return response(200, {
            "success": True,
            "message": "Delivery verified successfully.",
            "bundle": safe
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(409, "Delivery rejected. Check volunteer, code and bundle status.")


# =====================================================
# SHELTER DETAILS
# =====================================================

def get_shelter(user, data):
    shelter_id = data.get("shelterId")

    if not isinstance(shelter_id, str) or not shelter_id:
        return error(400, "Shelter ID is required.")

    items = load_board_items()

    shelter = None
    incoming = []
    delivered = []

    for item in items:
        if item.get("sk") == "SHELTER#" + shelter_id:
            shelter = item

        if item.get("shelterId") == shelter_id:
            # The assigned shelter account needs the code to verify handover.
            # Volunteers and other roles never receive it from this endpoint.
            shelter_can_verify = (
                user.get("role") == "shelter"
                and user.get("shelterId") == shelter_id
            )
            safe = {
                k: v for k, v in item.items()
                if k != "claimedBySub"
                and (k != "handoverCode" or shelter_can_verify)
            }

            if item.get("status") in ["claimed", "picked_up"]:
                incoming.append(safe)
            elif item.get("status") == "delivered":
                delivered.append(safe)

    if not shelter:
        return error(404, "Shelter not found.")

    need_b = int(shelter.get("needBlankets", 0))
    need_j = int(shelter.get("needJackets", 0))

    delivered_b = sum(int(x.get("blankets", 0)) for x in delivered)
    delivered_j = sum(int(x.get("jackets", 0)) for x in delivered)

    incoming_b = sum(int(x.get("blankets", 0)) for x in incoming)
    incoming_j = sum(int(x.get("jackets", 0)) for x in incoming)

    remaining_b = max(0, need_b - delivered_b)
    remaining_j = max(0, need_j - delivered_j)

    return response(200, {
        "success": True,
        "shelter": {
            k: v for k, v in shelter.items()
            if k != "privateNotes"
        },
        "incomingDonations": incoming,
        "deliveredDonations": delivered,
        "summary": {
            "requiredBlankets": need_b,
            "requiredJackets": need_j,
            "deliveredBlankets": delivered_b,
            "deliveredJackets": delivered_j,
            "incomingBlankets": incoming_b,
            "incomingJackets": incoming_j,
            "remainingBlankets": remaining_b,
            "remainingJackets": remaining_j,
            "unallocatedBlankets": max(0, remaining_b - incoming_b),
            "unallocatedJackets": max(0, remaining_j - incoming_j)
        }
    })


# =====================================================
# UPDATE SHELTER NEED
# =====================================================

def update_need(data):
    shelter_id = data.get("shelterId")

    if not isinstance(shelter_id, str) or not shelter_id:
        return error(400, "Shelter ID is required.")

    allowed = ["needBlankets", "needJackets", "people", "urgent"]
    updates = {}

    for field in allowed:
        if field not in data:
            continue

        value = data[field]

        if field == "urgent":
            if not isinstance(value, bool):
                return error(400, "Urgent must be true or false.")
        elif (
            isinstance(value, bool)
            or not isinstance(value, int)
            or value < 0
        ):
            return error(400, field + " must be a non-negative integer.")

        updates[field] = value

    if not updates:
        return error(400, "No valid fields supplied.")

    names = {"#" + k: k for k in updates}
    values = {":" + k: v for k, v in updates.items()}

    expression = "SET " + ", ".join(
        "#" + k + " = :" + k for k in updates
    )

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "SHELTER#" + shelter_id
            },
            UpdateExpression=expression,
            ExpressionAttributeNames=names,
            ExpressionAttributeValues=values,
            ConditionExpression="attribute_exists(pk)",
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Shelter not found.")

    log_activity(
        "SHELTER_REQUIREMENTS_UPDATED",
        shelter_id=shelter_id,
        details=updates
    )

    return response(200, {
        "success": True,
        "message": "Shelter requirements updated.",
        "updatedShelter": result["Attributes"]
    })


# =====================================================
# INVENTORY HELPERS
# =====================================================

def initialize_point_inventory(point_id):
    table.update_item(
        Key={
            "pk": "BOARD",
            "sk": "POINT#" + point_id
        },
        UpdateExpression=(
            "SET blanketsAvailable = if_not_exists(blanketsAvailable, :zero), "
            "jacketsAvailable = if_not_exists(jacketsAvailable, :zero)"
        ),
        ConditionExpression="attribute_exists(pk)",
        ExpressionAttributeValues={":zero": 0}
    )


def validate_quantities(blankets, jackets):
    for value in [blankets, jackets]:
        if (
            isinstance(value, bool)
            or not isinstance(value, int)
            or value < 0
        ):
            return False

    return True


# =====================================================
# RECORD DONATION
# =====================================================

def record_donation(user, data):
    if user.get("role") not in ["admin", "collection_point"]:
        return error(403, "Collection point permission required.")

    point_id = data.get("pointId")

    if user.get("role") == "collection_point":
        point_id = user.get("pointId")

    if not isinstance(point_id, str) or not point_id:
        return error(400, "Collection point ID is required.")

    blankets = data.get("blankets", 0)
    jackets = data.get("jackets", 0)

    if not validate_quantities(blankets, jackets):
        return error(400, "Quantities must be non-negative integers.")

    if blankets == 0 and jackets == 0:
        return error(400, "Enter at least one donation quantity.")

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "POINT#" + point_id
            },
            UpdateExpression=(
                "SET blanketsAvailable = "
                "if_not_exists(blanketsAvailable, :zero) + :blankets, "
                "jacketsAvailable = "
                "if_not_exists(jacketsAvailable, :zero) + :jackets"
            ),
            ConditionExpression="attribute_exists(pk)",
            ExpressionAttributeValues={
                ":zero": 0,
                ":blankets": blankets,
                ":jackets": jackets
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            "DONATION_RECORDED",
            details={
                "pointId": point_id,
                "blankets": blankets,
                "jackets": jackets
            }
        )

        return response(200, {
            "success": True,
            "message": "Donation stock recorded successfully.",
            "inventory": {
                "pointId": point_id,
                "blanketsAvailable": result["Attributes"]["blanketsAvailable"],
                "jacketsAvailable": result["Attributes"]["jacketsAvailable"]
            }
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Collection point not found.")


# =====================================================
# GET COLLECTION POINT INVENTORY
# =====================================================

def get_point_inventory(user, data):
    point_id = data.get("pointId")

    if user.get("role") == "collection_point":
        point_id = user.get("pointId")
    elif user.get("role") != "admin":
        return error(403, "Permission denied.")

    if not isinstance(point_id, str) or not point_id:
        return error(400, "Collection point ID is required.")

    point = table.get_item(
        Key={
            "pk": "BOARD",
            "sk": "POINT#" + point_id
        }
    ).get("Item")

    if not point:
        return error(404, "Collection point not found.")

    return response(200, {
        "success": True,
        "inventory": {
            "pointId": point_id,
            "name": point.get("name", ""),
            "area": point.get("area", ""),
            "blanketsAvailable": int(point.get("blanketsAvailable", 0)),
            "jacketsAvailable": int(point.get("jacketsAvailable", 0))
        }
    })


# =====================================================
# DYNAMODB SERIALIZATION FOR TRANSACTIONS
# =====================================================

def serialize_item(item):
    return {
        key: serializer.serialize(value)
        for key, value in item.items()
    }


# =====================================================
# CREATE BUNDLE - VALIDATED ATOMIC STOCK DEDUCTION
# =====================================================


def create_bundle(user, data):
    if user.get("role") != "collection_point":
        return error(403, "Only approved collection points can create bundles.")

    point_id = user.get("pointId")

    if not isinstance(point_id, str) or not point_id.strip():
        return error(403, "You are not assigned to a collection point.")

    if not isinstance(data, dict):
        return error(400, "Request body must be a JSON object.")

    blankets = data.get("blankets", 0)
    jackets = data.get("jackets", 0)

    if not validate_quantities(blankets, jackets):
        return error(400, "Quantities must be non-negative integers.")

    if blankets == 0 and jackets == 0:
        return error(400, "Enter at least one item quantity.")

    notes = data.get("notes", "")

    if not isinstance(notes, str):
        return error(400, "Notes must be text.")

    notes = notes.strip()

    if len(notes) > 1000:
        return error(400, "Notes must be 1000 characters or fewer.")

    bundle_id = str(uuid.uuid4())
    now = int(time.time())

    bundle_item = {
        "pk": "BOARD",
        "sk": "BUNDLE#" + bundle_id,
        "bundleId": bundle_id,
        "pointId": point_id,
        "blankets": blankets,
        "jackets": jackets,
        "status": "available",
        "createdAt": now
    }

    if notes:
        bundle_item["notes"] = notes

    try:
        initialize_point_inventory(point_id)

        client.transact_write_items(
            TransactItems=[
                {
                    "Update": {
                        "TableName": table.name,
                        "Key": {
                            "pk": {"S": "BOARD"},
                            "sk": {"S": "POINT#" + point_id}
                        },
                        "UpdateExpression": (
                            "SET #blankets = #blankets - :blankets, "
                            "#jackets = #jackets - :jackets"
                        ),
                        "ConditionExpression": (
                            "attribute_exists(pk) "
                            "AND #blankets >= :blankets "
                            "AND #jackets >= :jackets"
                        ),
                        "ExpressionAttributeNames": {
                            "#blankets": "blanketsAvailable",
                            "#jackets": "jacketsAvailable"
                        },
                        "ExpressionAttributeValues": {
                            ":blankets": serializer.serialize(Decimal(blankets)),
                            ":jackets": serializer.serialize(Decimal(jackets))
                        }
                    }
                },
                {
                    "Put": {
                        "TableName": table.name,
                        "Item": serialize_item(bundle_item),
                        "ConditionExpression": "attribute_not_exists(pk)"
                    }
                }
            ]
        )

        log_activity(
            "BUNDLE_CREATED",
            bundle_id=bundle_id,
            details={
                "pointId": point_id,
                "blankets": blankets,
                "jackets": jackets
            }
        )

        return response(201, {
            "success": True,
            "message": "Bundle created successfully.",
            "bundle": bundle_item
        })

    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")
        print("Bundle creation AWS error:", str(e))

        if code in (
            "TransactionCanceledException",
            "ConditionalCheckFailedException"
        ):
            return error(
                409,
                "Bundle creation rejected. Check collection point stock."
            )

        raise

# =====================================================
# DASHBOARD STATISTICS
# =====================================================

def get_stats():
    items = load_board_items()

    points = [
        x for x in items
        if x.get("sk", "").startswith("POINT#")
    ]

    shelters = [
        x for x in items
        if x.get("sk", "").startswith("SHELTER#")
    ]

    bundles = [
        x for x in items
        if x.get("sk", "").startswith("BUNDLE#")
    ]

    delivered = [
        x for x in bundles
        if x.get("status") == "delivered"
    ]

    statistics = {
        "totalBundles": len(bundles),
        "availableBundles": sum(x.get("status") == "available" for x in bundles),
        "claimedBundles": sum(x.get("status") == "claimed" for x in bundles),
        "pickedUpBundles": sum(x.get("status") == "picked_up" for x in bundles),
        "deliveredBundles": len(delivered),
        "totalCollectionPoints": len(points),
        "totalShelters": len(shelters),
        "urgentShelters": sum(x.get("urgent") is True for x in shelters),
        "totalBlanketsDelivered": sum(int(x.get("blankets", 0)) for x in delivered),
        "totalJacketsDelivered": sum(int(x.get("jackets", 0)) for x in delivered),
        "totalBlanketsRequired": sum(int(x.get("needBlankets", 0)) for x in shelters),
        "totalJacketsRequired": sum(int(x.get("needJackets", 0)) for x in shelters),
        "totalBlanketsAvailableAtPoints": sum(int(x.get("blanketsAvailable", 0)) for x in points),
        "totalJacketsAvailableAtPoints": sum(int(x.get("jacketsAvailable", 0)) for x in points)
    }

    return response(200, {
        "success": True,
        "statistics": statistics
    })


# =====================================================
# SMART MATCHING
# =====================================================

def get_matches():
    items = load_board_items()

    shelters = [
        x for x in items
        if x.get("sk", "").startswith("SHELTER#")
    ]

    bundles = [
        x for x in items
        if x.get("sk", "").startswith("BUNDLE#")
        and x.get("status") == "available"
    ]

    needs = {}

    for shelter in shelters:
        sid = shelter["sk"].replace("SHELTER#", "")

        delivered_b = 0
        delivered_j = 0
        incoming_b = 0
        incoming_j = 0

        for bundle in items:
            if bundle.get("shelterId") != sid:
                continue

            if bundle.get("status") == "delivered":
                delivered_b += int(bundle.get("blankets", 0))
                delivered_j += int(bundle.get("jackets", 0))
            elif bundle.get("status") in ["claimed", "picked_up"]:
                incoming_b += int(bundle.get("blankets", 0))
                incoming_j += int(bundle.get("jackets", 0))

        needs[sid] = {
            "name": shelter.get("name", sid),
            "area": shelter.get("area", "Unknown"),
            "urgent": shelter.get("urgent", False),
            "blankets": max(
                0,
                int(shelter.get("needBlankets", 0))
                - delivered_b - incoming_b
            ),
            "jackets": max(
                0,
                int(shelter.get("needJackets", 0))
                - delivered_j - incoming_j
            )
        }

    recommendations = []
    bundles.sort(key=lambda x: x.get("sk", ""))

    for bundle in bundles:
        bb = int(bundle.get("blankets", 0))
        bj = int(bundle.get("jackets", 0))

        best = None
        best_score = -1

        for sid, need in needs.items():
            mb = min(bb, need["blankets"])
            mj = min(bj, need["jackets"])

            if mb == 0 and mj == 0:
                continue

            coverage = []

            if bb > 0 and need["blankets"] > 0:
                coverage.append(mb / need["blankets"])

            if bj > 0 and need["jackets"] > 0:
                coverage.append(mj / need["jackets"])

            score = (
                (100 if need["urgent"] else 0)
                + (sum(coverage) / len(coverage) * 100)
            )

            if score > best_score:
                best_score = score
                best = {
                    "shelterId": sid,
                    "name": need["name"],
                    "area": need["area"],
                    "urgent": need["urgent"],
                    "blankets": mb,
                    "jackets": mj
                }

        if best:
            recommendations.append({
                "bundleId": bundle["sk"].replace("BUNDLE#", ""),
                "shelterId": best["shelterId"],
                "recommendedShelter": best["name"],
                "area": best["area"],
                "priority": "HIGH" if best["urgent"] else "MEDIUM",
                "score": round(best_score, 2),
                "recommendedQuantities": {
                    "blankets": best["blankets"],
                    "jackets": best["jackets"]
                }
            })

            needs[best["shelterId"]]["blankets"] -= best["blankets"]
            needs[best["shelterId"]]["jackets"] -= best["jackets"]

    return response(200, {
        "success": True,
        "totalAvailableBundles": len(bundles),
        "totalRecommendations": len(recommendations),
        "unmatchedBundles": len(bundles) - len(recommendations),
        "recommendations": recommendations
    })


# =====================================================
# HELP AND SUPPORT
# =====================================================

def submit_support_request(user, data):
    category = data.get("category", "")
    subject = data.get("subject", "")
    description = data.get("description", "")

    if not isinstance(subject, str) or not isinstance(description, str):
        return error(400, "Invalid subject or description.")

    subject = subject.strip()
    description = description.strip()

    if category not in ["contact", "problem", "complaint"]:
        return error(400, "Invalid support category.")

    if not subject or not description:
        return error(400, "Subject and description are required.")

    if len(subject) > 120:
        return error(400, "Subject must be under 120 characters.")

    if len(description) > 2000:
        return error(400, "Description must be under 2000 characters.")

    request_id = "SUP" + secrets.token_hex(5).upper()
    now = int(time.time())

    item = {
        "pk": "BOARD",
        "sk": "SUPPORT#" + request_id,
        "requestId": request_id,
        "userId": user["userId"],
        "userName": user.get("name", ""),
        "userEmail": user.get("email", ""),
        "userRole": user.get("role", ""),
        "category": category,
        "subject": subject,
        "description": description,
        "status": "Pending",
        "createdAt": now
    }

    table.put_item(
        Item=item,
        ConditionExpression="attribute_not_exists(pk)"
    )

    log_activity(
        "SUPPORT_REQUEST_SUBMITTED",
        details={
            "requestId": request_id,
            "category": category
        }
    )

    return response(201, {
        "success": True,
        "message": "Your support request has been submitted.",
        "requestId": request_id,
        "status": "Pending"
    })


def get_my_support_requests(user):
    items = load_board_items()

    requests = [
        item for item in items
        if item.get("sk", "").startswith("SUPPORT#")
        and item.get("userId") == user["userId"]
    ]

    requests.sort(
        key=lambda x: x.get("createdAt", 0),
        reverse=True
    )

    return response(200, {
        "success": True,
        "requests": requests,
        "totalRequests": len(requests)
    })


def get_all_support_requests():
    items = load_board_items()

    requests = [
        item for item in items
        if item.get("sk", "").startswith("SUPPORT#")
    ]

    requests.sort(
        key=lambda x: x.get("createdAt", 0),
        reverse=True
    )

    return response(200, {
        "success": True,
        "requests": requests,
        "totalRequests": len(requests)
    })


def update_support_request(data):
    request_id = data.get("requestId")
    status = data.get("status")
    admin_response = data.get("adminResponse", "")

    if not isinstance(request_id, str) or not request_id:
        return error(400, "Request ID is required.")

    if status not in ["Pending", "Under Review", "Resolved", "Rejected"]:
        return error(400, "Invalid support request status.")

    if not isinstance(admin_response, str):
        return error(400, "Invalid admin response.")

    admin_response = admin_response.strip()

    if len(admin_response) > 2000:
        return error(400, "Admin response is too long.")

    now = int(time.time())

    try:
        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "SUPPORT#" + request_id
            },
            UpdateExpression=(
                "SET #status = :status, "
                "adminResponse = :adminResponse, "
                "updatedAt = :updatedAt"
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":status": status,
                ":adminResponse": admin_response,
                ":updatedAt": now
            },
            ConditionExpression="attribute_exists(pk)",
            ReturnValues="ALL_NEW"
        )
    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:
        return error(404, "Support request not found.")

    return response(200, {
        "success": True,
        "message": "Support request updated successfully.",
        "request": result["Attributes"]
    })


# =====================================================
# MAIN REQUEST HANDLER
# =====================================================

def lambda_handler(event, context):
    try:
        method = (
            event.get("requestContext", {})
            .get("http", {})
            .get("method", "GET")
        )

        if method == "OPTIONS":
            return response(200, {"message": "OK"})

        identity = get_identity(event)

        if not identity:
            return error(401, "Authentication required.")

        if method == "GET":
            user, auth_error = get_user_context(event)
            if auth_error:
                return auth_error

            query = event.get("queryStringParameters") or {}
            action = query.get("action", "getBoard")

            if action == "getBoard":
                return get_board()
            if action == "getStats":
                denied = require_role(user, ["admin"])
                return denied or get_stats()
            if action == "getActivityLogs":
                denied = require_role(user, ["admin"])
                return denied or get_activity_logs(query)
            if action == "getPointInventory":
                return get_point_inventory(user, query)
            if action == "getShelter":
                shelter_id = query.get("shelterId")
                role = user.get("role")
                if role == "shelter" and shelter_id != user.get("shelterId"):
                    return error(403, "You can only view your assigned shelter.")
                if role not in ["shelter", "admin", "volunteer"]:
                    return error(403, "Permission denied.")
                return get_shelter(user, query)
            if action == "getMySupportRequests":
                return get_my_support_requests(user)
            if action == "getAllSupportRequests":
                denied = require_role(user, ["admin"])
                return denied or get_all_support_requests()

            return error(400, "Invalid action.")

        body = event.get("body", "{}")

        try:
            if isinstance(body, str):
                data = json.loads(body or "{}")
            else:
                data = body or {}
        except (json.JSONDecodeError, TypeError, ValueError):
            return error(400, "Request body contains invalid JSON.")

        if not isinstance(data, dict):
            return error(400, "Request body must be a JSON object.")

        action = data.get("action")

        # Available before account approval

        if action == "requestAccess":
            return request_access(event, data)

        if action == "getMyProfile":
            return get_my_profile(identity)

        # Remaining actions require an active account

        user, auth_error = get_user_context(event)

        if auth_error:
            return auth_error

        role = user.get("role")

        # Admin actions

        if action == "setUserRole":
            denied = require_role(user, ["admin"])
            if denied:
                return denied
            return set_user_role(data)

        if action == "getStats":
            denied = require_role(user, ["admin"])
            if denied:
                return denied
            return get_stats()

        if action == "getActivityLogs":
            denied = require_role(user, ["admin"])
            if denied:
                return denied
            return get_activity_logs(data)

        # Support actions

        if action == "submitSupportRequest":
            return submit_support_request(user, data)

        if action == "getMySupportRequests":
            return get_my_support_requests(user)

        if action == "getAllSupportRequests":
            denied = require_role(user, ["admin"])
            if denied:
                return denied
            return get_all_support_requests()

        if action == "updateSupportRequest":
            denied = require_role(user, ["admin"])
            if denied:
                return denied
            return update_support_request(data)

        # Board

        if action == "getBoard":
            return get_board()

        # Inventory actions

        if action == "recordDonation":
            return record_donation(user, data)

        if action == "getPointInventory":
            return get_point_inventory(user, data)

        # Volunteer actions

        if action == "claimBundle":
            return claim_bundle(user, data)

        if action == "markPickedUp":
            denied = require_role(user, ["volunteer"])
            if denied:
                return denied
            return mark_picked_up(user, data)

        if action == "releaseClaim":
            denied = require_role(user, ["volunteer"])
            if denied:
                return denied
            return release_claim(user, data)

        if action == "markDelivered":
            denied = require_role(user, ["volunteer"])
            if denied:
                return denied
            return mark_delivered(user, data)

        if action == "getMatches":
            denied = require_role(user, ["volunteer", "admin"])
            if denied:
                return denied
            return get_matches()

        # Shelter actions

        if action == "getShelter":
            shelter_id = data.get("shelterId")

            if role == "shelter" and shelter_id != user.get("shelterId"):
                return error(403, "You can only view your assigned shelter.")

            if role not in ["shelter", "admin", "volunteer"]:
                return error(403, "Permission denied.")

            return get_shelter(user, data)

        if action == "updateNeed":
            shelter_id = data.get("shelterId")

            if role == "shelter" and shelter_id != user.get("shelterId"):
                return error(403, "You can only update your assigned shelter.")

            if role not in ["shelter", "admin"]:
                return error(403, "Permission denied.")

            return update_need(data)

        # Collection point actions

        if action == "createBundle":
            return create_bundle(user, data)

        return error(400, "Invalid action.")

    except ClientError as e:
        code = e.response.get("Error", {}).get("Code", "")

        if code == "ConditionalCheckFailedException":
            return error(409, "The requested change could not be completed.")

        print("AWS error:", str(e))
        return error(500, "A database operation failed.")

    except Exception as e:
        print("Backend error:", str(e))
        return error(500, "An unexpected backend error occurred.")
