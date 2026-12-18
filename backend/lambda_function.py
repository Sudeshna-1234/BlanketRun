import json
import boto3
import secrets
import time

from decimal import Decimal
from boto3.dynamodb.conditions import Key, Attr

dynamodb = boto3.resource("dynamodb")
table = dynamodb.Table("BlanketRun")


# RESPONSE AND JSON HELPERS

def decimal_converter(obj):
    if isinstance(obj, Decimal):
        return int(obj) if obj % 1 == 0 else float(obj)
    raise TypeError


def response(status, data):
    return {
        "statusCode": status,
        "headers": {
            "Content-Type": "application/json",
            "Access-Control-Allow-Headers": "content-type",
            "Access-Control-Allow-Origin": "*",
            "Access-Control-Allow-Methods": "GET,POST,OPTIONS"
        },
        "body": json.dumps(data, default=decimal_converter)
    }


# LOAD ALL BOARD ITEMS

def load_board_items():

    items = []

    result = table.query(
        KeyConditionExpression=Key("pk").eq("BOARD")
    )

    items.extend(result.get("Items", []))

    while "LastEvaluatedKey" in result:

        result = table.query(
            KeyConditionExpression=Key("pk").eq("BOARD"),
            ExclusiveStartKey=result["LastEvaluatedKey"]
        )

        items.extend(result.get("Items", []))

    return items


# ACTIVITY LOG SYSTEM

def log_activity(action, bundle_id=None, volunteer_name=None,
                 shelter_id=None, details=None):

    try:

        now = int(time.time())

        log_id = (
            "LOG#" + str(now) + "#" +
            secrets.token_hex(4)
        )

        item = {
            "pk": "BOARD",
            "sk": log_id,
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

        return True

    except Exception as e:

        print("Activity log error:", str(e))
        return False


def get_activity_logs(data):

    try:

        limit = data.get("limit", 50)

        if (
            isinstance(limit, bool)
            or not isinstance(limit, int)
            or limit < 1
        ):
            limit = 50

        limit = min(limit, 100)

        result = table.query(
            KeyConditionExpression=(
                Key("pk").eq("BOARD") &
                Key("sk").begins_with("LOG#")
            ),
            ScanIndexForward=False,
            Limit=limit
        )

        logs = result.get("Items", [])

        return response(200, {
            "success": True,
            "message": "Activity logs loaded successfully.",
            "totalLogs": len(logs),
            "logs": logs
        })

    except Exception as e:

        return response(500, {
            "success": False,
            "message": "Could not load activity logs.",
            "error": str(e)
        })


# DASHBOARD STATISTICS

def get_stats():

    try:

        items = load_board_items()

        points = [
            item for item in items
            if item.get("sk", "").startswith("POINT#")
        ]

        shelters = [
            item for item in items
            if item.get("sk", "").startswith("SHELTER#")
        ]

        bundles = [
            item for item in items
            if item.get("sk", "").startswith("BUNDLE#")
        ]

        available = [
            b for b in bundles
            if b.get("status") == "available"
        ]

        claimed = [
            b for b in bundles
            if b.get("status") == "claimed"
        ]

        picked_up = [
            b for b in bundles
            if b.get("status") == "picked_up"
        ]

        delivered = [
            b for b in bundles
            if b.get("status") == "delivered"
        ]

        urgent_shelters = [
            s for s in shelters
            if s.get("urgent") is True
        ]

        total_blankets_delivered = sum(
            int(b.get("blankets", 0))
            for b in delivered
        )

        total_jackets_delivered = sum(
            int(b.get("jackets", 0))
            for b in delivered
        )

        total_blankets_required = sum(
            int(s.get("needBlankets", 0))
            for s in shelters
        )

        total_jackets_required = sum(
            int(s.get("needJackets", 0))
            for s in shelters
        )

        statistics = {

            "totalBundles": len(bundles),

            "availableBundles": len(available),

            "claimedBundles": len(claimed),

            "pickedUpBundles": len(picked_up),

            "deliveredBundles": len(delivered),

            "totalCollectionPoints": len(points),

            "totalShelters": len(shelters),

            "urgentShelters": len(urgent_shelters),

            "totalBlanketsDelivered": total_blankets_delivered,

            "totalJacketsDelivered": total_jackets_delivered,

            "totalBlanketsRequired": total_blankets_required,

            "totalJacketsRequired": total_jackets_required

        }

        return response(200, {

            "success": True,

            "message": "Dashboard statistics loaded successfully.",

            "statistics": statistics

        })

    except Exception as e:

        return response(500, {

            "success": False,

            "message": "Could not load dashboard statistics.",

            "error": str(e)

        })


# GET COMPLETE BOARD

def get_board():

    items = load_board_items()

    points = []
    shelters = []
    bundles = []

    for item in items:

        key = item["sk"]

        if key.startswith("POINT#"):
            points.append(item)

        elif key.startswith("SHELTER#"):
            shelters.append(item)

        elif key.startswith("BUNDLE#"):
            bundles.append(item)

    return response(200, {

        "success": True,

        "message": "BlanketRun board loaded successfully",

        "points": points,

        "shelters": shelters,

        "bundles": bundles,

        "totalBundles": len(bundles)

    })


# CLAIM BUNDLE

def claim_bundle(data):

    bundle_id = data.get("bundleId")
    volunteer_name = data.get("volunteerName")
    shelter_id = data.get("shelterId")

    if not bundle_id or not volunteer_name or not shelter_id:

        return response(400, {
            "success": False,
            "message": "Bundle ID, volunteer name and shelter ID are required."
        })

    now = int(time.time())
    expiry = now + 900

    handover_code = str(
        secrets.randbelow(900000) + 100000
    )

    try:

        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :claimed, "
                "claimedBy = :volunteer, "
                "shelterId = :shelter, "
                "claimedAt = :time, "
                "claimExpiresAt = :expiry, "
                "handoverCode = :code"
            ),
            ConditionExpression=Attr("status").eq("available"),
            ExpressionAttributeNames={
                "#status": "status"
            },
            ExpressionAttributeValues={
                ":claimed": "claimed",
                ":volunteer": volunteer_name,
                ":shelter": shelter_id,
                ":time": now,
                ":expiry": expiry,
                ":code": handover_code
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            action="BUNDLE_CLAIMED",
            bundle_id=bundle_id,
            volunteer_name=volunteer_name,
            shelter_id=shelter_id
        )

        return response(200, {

            "success": True,

            "message": "Bundle claimed successfully!",

            "bundle": result["Attributes"],

            "handoverCode": handover_code,

            "claimExpiresAt": expiry

        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:

        return response(409, {
            "success": False,
            "message": "Bundle has already been claimed or is unavailable."
        })


# MARK BUNDLE AS PICKED UP

def mark_picked_up(data):

    bundle_id = data.get("bundleId")
    volunteer_name = data.get("volunteerName")

    if not bundle_id or not volunteer_name:

        return response(400, {
            "success": False,
            "message": "Bundle ID and volunteer name are required."
        })

    try:

        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :picked, pickedUpAt = :time"
            ),
            ConditionExpression=(
                Attr("status").eq("claimed") &
                Attr("claimedBy").eq(volunteer_name)
            ),
            ExpressionAttributeNames={
                "#status": "status"
            },
            ExpressionAttributeValues={
                ":picked": "picked_up",
                ":time": int(time.time())
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            action="BUNDLE_PICKED_UP",
            bundle_id=bundle_id,
            volunteer_name=volunteer_name,
            shelter_id=result["Attributes"].get("shelterId")
        )

        return response(200, {
            "success": True,
            "message": "Bundle marked as picked up!",
            "bundle": result["Attributes"]
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:

        return response(409, {
            "success": False,
            "message": "Pickup rejected. Check bundle status and volunteer name."
        })


# RELEASE CLAIM

def release_claim(data):

    bundle_id = data.get("bundleId")
    volunteer_name = data.get("volunteerName")

    if not bundle_id or not volunteer_name:

        return response(400, {
            "success": False,
            "message": "Bundle ID and volunteer name are required."
        })

    try:

        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :available "
                "REMOVE claimedBy, shelterId, claimExpiresAt, handoverCode"
            ),
            ConditionExpression=(
                Attr("status").eq("claimed") &
                Attr("claimedBy").eq(volunteer_name)
            ),
            ExpressionAttributeNames={
                "#status": "status"
            },
            ExpressionAttributeValues={
                ":available": "available"
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            action="BUNDLE_CLAIM_RELEASED",
            bundle_id=bundle_id,
            volunteer_name=volunteer_name
        )

        return response(200, {

            "success": True,

            "message": "Claim released successfully! Bundle is available again.",

            "bundle": result["Attributes"]

        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:

        return response(409, {
            "success": False,
            "message": "Release rejected. Only the claiming volunteer can release a claimed bundle before pickup."
        })


# MARK BUNDLE AS DELIVERED

def mark_delivered(data):

    bundle_id = data.get("bundleId")
    volunteer_name = data.get("volunteerName")
    handover_code = data.get("handoverCode")

    if not bundle_id or not volunteer_name or not handover_code:

        return response(400, {
            "success": False,
            "message": "Bundle ID, volunteer name and handover code are required."
        })

    try:

        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "BUNDLE#" + bundle_id
            },
            UpdateExpression=(
                "SET #status = :delivered, deliveredAt = :time"
            ),
            ConditionExpression=(
                Attr("status").eq("picked_up") &
                Attr("claimedBy").eq(volunteer_name) &
                Attr("handoverCode").eq(str(handover_code))
            ),
            ExpressionAttributeNames={
                "#status": "status"
            },
            ExpressionAttributeValues={
                ":delivered": "delivered",
                ":time": int(time.time())
            },
            ReturnValues="ALL_NEW"
        )

        log_activity(
            action="BUNDLE_DELIVERED",
            bundle_id=bundle_id,
            volunteer_name=volunteer_name,
            shelter_id=result["Attributes"].get("shelterId")
        )

        return response(200, {
            "success": True,
            "message": "Bundle delivered successfully!",
            "bundle": result["Attributes"]
        })

    except dynamodb.meta.client.exceptions.ConditionalCheckFailedException:

        return response(409, {
            "success": False,
            "message": "Delivery rejected. Check volunteer name, handover code and bundle status."
        })


# GET SHELTER DETAILS

def get_shelter(data):

    shelter_id = data.get("shelterId")

    if not shelter_id:

        return response(400, {
            "success": False,
            "message": "Shelter ID is required."
        })

    items = load_board_items()

    shelter = None
    incoming = []
    delivered = []

    for item in items:

        if item.get("sk") == "SHELTER#" + shelter_id:
            shelter = item

        if item.get("shelterId") == shelter_id:

            if item.get("status") in ["claimed", "picked_up"]:
                incoming.append(item)

            elif item.get("status") == "delivered":
                delivered.append(item)

    if not shelter:

        return response(404, {
            "success": False,
            "message": "Shelter not found."
        })

    need_blankets = int(shelter.get("needBlankets", 0))
    need_jackets = int(shelter.get("needJackets", 0))

    delivered_blankets = sum(
        int(item.get("blankets", 0)) for item in delivered
    )

    delivered_jackets = sum(
        int(item.get("jackets", 0)) for item in delivered
    )

    incoming_blankets = sum(
        int(item.get("blankets", 0)) for item in incoming
    )

    incoming_jackets = sum(
        int(item.get("jackets", 0)) for item in incoming
    )

    remaining_blankets = max(
        0, need_blankets - delivered_blankets
    )

    remaining_jackets = max(
        0, need_jackets - delivered_jackets
    )

    return response(200, {

        "success": True,

        "shelter": shelter,

        "incomingDonations": incoming,

        "deliveredDonations": delivered,

        "summary": {

            "requiredBlankets": need_blankets,

            "requiredJackets": need_jackets,

            "deliveredBlankets": delivered_blankets,

            "deliveredJackets": delivered_jackets,

            "incomingBlankets": incoming_blankets,

            "incomingJackets": incoming_jackets,

            "remainingBlankets": remaining_blankets,

            "remainingJackets": remaining_jackets,

            "unallocatedBlankets": max(
                0, remaining_blankets - incoming_blankets
            ),

            "unallocatedJackets": max(
                0, remaining_jackets - incoming_jackets
            )

        }

    })


# UPDATE SHELTER REQUIREMENTS

def update_need(data):

    shelter_id = data.get("shelterId")

    if not shelter_id:

        return response(400, {
            "success": False,
            "message": "Shelter ID is required."
        })

    allowed_fields = [
        "needBlankets",
        "needJackets",
        "people",
        "urgent"
    ]

    updates = {}

    for field in allowed_fields:

        if field in data:

            value = data[field]

            if field == "urgent":

                if not isinstance(value, bool):

                    return response(400, {
                        "success": False,
                        "message": "Urgent must be true or false."
                    })

            else:

                if (
                    isinstance(value, bool)
                    or not isinstance(value, int)
                    or value < 0
                ):

                    return response(400, {
                        "success": False,
                        "message": field + " must be a non-negative integer."
                    })

            updates[field] = value

    if not updates:

        return response(400, {
            "success": False,
            "message": "Provide at least one field to update."
        })

    try:

        existing = table.get_item(
            Key={
                "pk": "BOARD",
                "sk": "SHELTER#" + shelter_id
            }
        )

        if "Item" not in existing:

            return response(404, {
                "success": False,
                "message": "Shelter not found."
            })

        update_expression = "SET " + ", ".join(
            "#" + field + " = :" + field
            for field in updates
        )

        expression_names = {
            "#" + field: field for field in updates
        }

        expression_values = {
            ":" + field: value
            for field, value in updates.items()
        }

        result = table.update_item(
            Key={
                "pk": "BOARD",
                "sk": "SHELTER#" + shelter_id
            },
            UpdateExpression=update_expression,
            ExpressionAttributeNames=expression_names,
            ExpressionAttributeValues=expression_values,
            ReturnValues="ALL_NEW"
        )

        log_activity(
            action="SHELTER_REQUIREMENTS_UPDATED",
            shelter_id=shelter_id,
            details=updates
        )

        return response(200, {

            "success": True,

            "message": "Shelter requirements updated successfully!",

            "updatedShelter": result["Attributes"]

        })

    except Exception as e:

        return response(500, {
            "success": False,
            "message": "Could not update shelter requirements.",
            "error": str(e)
        })


# SMART SHELTER MATCHING

def get_matches(data):

    try:

        items = load_board_items()

        shelters = [
            item for item in items
            if item.get("sk", "").startswith("SHELTER#")
        ]

        available_bundles = [
            item for item in items
            if item.get("sk", "").startswith("BUNDLE#")
            and item.get("status") == "available"
        ]

        if not shelters:

            return response(200, {

                "success": True,

                "message": "No shelters are registered yet.",

                "recommendations": [],

                "unmatchedBundles": len(available_bundles)

            })

        shelter_needs = {}

        for shelter in shelters:

            shelter_id = shelter["sk"].replace("SHELTER#", "")

            need_blankets = int(shelter.get("needBlankets", 0))
            need_jackets = int(shelter.get("needJackets", 0))

            delivered_blankets = 0
            delivered_jackets = 0
            incoming_blankets = 0
            incoming_jackets = 0

            for bundle in items:

                if bundle.get("shelterId") != shelter_id:
                    continue

                status = bundle.get("status")

                if status == "delivered":

                    delivered_blankets += int(
                        bundle.get("blankets", 0)
                    )

                    delivered_jackets += int(
                        bundle.get("jackets", 0)
                    )

                elif status in ["claimed", "picked_up"]:

                    incoming_blankets += int(
                        bundle.get("blankets", 0)
                    )

                    incoming_jackets += int(
                        bundle.get("jackets", 0)
                    )

            remaining_blankets = max(
                0, need_blankets - delivered_blankets
            )

            remaining_jackets = max(
                0, need_jackets - delivered_jackets
            )

            shelter_needs[shelter_id] = {

                "name": shelter.get("name", shelter_id),

                "area": shelter.get("area", "Unknown"),

                "urgent": shelter.get("urgent", False),

                "blankets": max(
                    0, remaining_blankets - incoming_blankets
                ),

                "jackets": max(
                    0, remaining_jackets - incoming_jackets
                )

            }

        recommendations = []

        available_bundles.sort(
            key=lambda b: b.get("sk", "")
        )

        for bundle in available_bundles:

            bundle_blankets = int(
                bundle.get("blankets", 0)
            )

            bundle_jackets = int(
                bundle.get("jackets", 0)
            )

            best_shelter_id = None
            best_score = -1
            best_coverage = None

            for shelter_id, need in shelter_needs.items():

                unmet_blankets = need["blankets"]
                unmet_jackets = need["jackets"]

                blanket_match = min(
                    bundle_blankets, unmet_blankets
                )

                jacket_match = min(
                    bundle_jackets, unmet_jackets
                )

                if blanket_match == 0 and jacket_match == 0:
                    continue

                coverage_scores = []

                if bundle_blankets > 0 and unmet_blankets > 0:

                    coverage_scores.append(
                        blanket_match / unmet_blankets
                    )

                if bundle_jackets > 0 and unmet_jackets > 0:

                    coverage_scores.append(
                        jacket_match / unmet_jackets
                    )

                coverage = (
                    sum(coverage_scores) /
                    len(coverage_scores)
                )

                urgency_bonus = (
                    100 if need["urgent"] else 0
                )

                score = urgency_bonus + (
                    coverage * 100
                )

                if score > best_score:

                    best_score = score
                    best_shelter_id = shelter_id

                    best_coverage = {

                        "blankets": blanket_match,

                        "jackets": jacket_match

                    }

            if best_shelter_id is None:
                continue

            selected = shelter_needs[best_shelter_id]

            priority = (
                "HIGH" if selected["urgent"] else "MEDIUM"
            )

            reasons = []

            if selected["urgent"]:

                reasons.append(
                    "Shelter has marked its requirement urgent."
                )

            if best_coverage["blankets"] > 0:

                reasons.append(
                    str(best_coverage["blankets"]) +
                    " blankets can help meet its unmet requirement."
                )

            if best_coverage["jackets"] > 0:

                reasons.append(
                    str(best_coverage["jackets"]) +
                    " jackets can help meet its unmet requirement."
                )

            recommendations.append({

                "bundleId": bundle["sk"].replace(
                    "BUNDLE#", ""
                ),

                "shelterId": best_shelter_id,

                "recommendedShelter": selected["name"],

                "area": selected["area"],

                "priority": priority,

                "score": round(best_score, 2),

                "reason": " ".join(reasons),

                "bundleQuantities": {

                    "blankets": bundle_blankets,

                    "jackets": bundle_jackets

                },

                "recommendedQuantities": best_coverage

            })

            selected["blankets"] = max(
                0,
                selected["blankets"] -
                best_coverage["blankets"]
            )

            selected["jackets"] = max(
                0,
                selected["jackets"] -
                best_coverage["jackets"]
            )

        unmatched = (
            len(available_bundles) -
            len(recommendations)
        )

        return response(200, {

            "success": True,

            "message": "Smart shelter matching completed successfully!",

            "totalAvailableBundles": len(
                available_bundles
            ),

            "totalRecommendations": len(
                recommendations
            ),

            "unmatchedBundles": unmatched,

            "recommendations": recommendations

        })

    except Exception as e:

        return response(500, {
            "success": False,
            "message": "Could not generate shelter matches.",
            "error": str(e)
        })


# MAIN LAMBDA HANDLER

def lambda_handler(event, context):

    try:

        method = event.get(
            "requestContext", {}
        ).get("http", {}).get("method", "GET")

        if method == "OPTIONS":

            return response(200, {
                "message": "OK"
            })

        if method == "GET":

            return get_board()

        body = event.get("body", "{}")

        if isinstance(body, str):
            data = json.loads(body)
        else:
            data = body or {}

        action = data.get("action")

        if action == "claimBundle":
            return claim_bundle(data)

        if action == "markPickedUp":
            return mark_picked_up(data)

        if action == "releaseClaim":
            return release_claim(data)

        if action == "markDelivered":
            return mark_delivered(data)

        if action == "getShelter":
            return get_shelter(data)

        if action == "getBoard":
            return get_board()

        if action == "updateNeed":
            return update_need(data)

        if action == "getMatches":
            return get_matches(data)

        if action == "getActivityLogs":
            return get_activity_logs(data)

        if action == "getStats":
            return get_stats()

        return response(400, {
            "success": False,
            "message": "Invalid action."
        })

    except Exception as e:

        return response(500, {
            "success": False,
            "error": str(e)
        })
