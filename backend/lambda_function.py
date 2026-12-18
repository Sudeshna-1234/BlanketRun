import json
import boto3
import secrets
import time

from decimal import Decimal
from boto3.dynamodb.conditions import Key, Attr

dynamodb = boto3.resource("dynamodb")
table = dynamodb.Table("BlanketRun")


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
    handover_code = str(secrets.randbelow(900000) + 100000)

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
                "claimExpiresAt = :expiry, "
                "handoverCode = :code"
            ),
            ConditionExpression=Attr("status").eq("available"),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":claimed": "claimed",
                ":volunteer": volunteer_name,
                ":shelter": shelter_id,
                ":expiry": expiry,
                ":code": handover_code
            },
            ReturnValues="ALL_NEW"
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
            UpdateExpression="SET #status = :picked, pickedUpAt = :time",
            ConditionExpression=(
                Attr("status").eq("claimed") &
                Attr("claimedBy").eq(volunteer_name)
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":picked": "picked_up",
                ":time": int(time.time())
            },
            ReturnValues="ALL_NEW"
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
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":available": "available"
            },
            ReturnValues="ALL_NEW"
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
            UpdateExpression="SET #status = :delivered, deliveredAt = :time",
            ConditionExpression=(
                Attr("status").eq("picked_up") &
                Attr("claimedBy").eq(volunteer_name) &
                Attr("handoverCode").eq(str(handover_code))
            ),
            ExpressionAttributeNames={"#status": "status"},
            ExpressionAttributeValues={
                ":delivered": "delivered",
                ":time": int(time.time())
            },
            ReturnValues="ALL_NEW"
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

    remaining_blankets = max(0, need_blankets - delivered_blankets)
    remaining_jackets = max(0, need_jackets - delivered_jackets)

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
            ":" + field: value for field, value in updates.items()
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


# NEW FEATURE: SMART SHELTER MATCHING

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

        # Calculate each shelter's actual unmet requirements.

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
                    delivered_blankets += int(bundle.get("blankets", 0))
                    delivered_jackets += int(bundle.get("jackets", 0))

                elif status in ["claimed", "picked_up"]:
                    incoming_blankets += int(bundle.get("blankets", 0))
                    incoming_jackets += int(bundle.get("jackets", 0))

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

        # Process bundles in a consistent order.
        available_bundles.sort(key=lambda b: b.get("sk", ""))

        for bundle in available_bundles:

            bundle_blankets = int(bundle.get("blankets", 0))
            bundle_jackets = int(bundle.get("jackets", 0))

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

                coverage = sum(coverage_scores) / len(coverage_scores)

                urgency_bonus = 100 if need["urgent"] else 0

                score = urgency_bonus + (coverage * 100)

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

            priority = "HIGH" if selected["urgent"] else "MEDIUM"

            reasons = []

            if selected["urgent"]:
                reasons.append("Shelter has marked its requirement urgent.")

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
                "bundleId": bundle["sk"].replace("BUNDLE#", ""),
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

            # Reserve the recommended quantities in the matching calculation.
            # This prevents later recommendations from exceeding the need.

            selected["blankets"] = max(
                0, selected["blankets"] - best_coverage["blankets"]
            )

            selected["jackets"] = max(
                0, selected["jackets"] - best_coverage["jackets"]
            )

        unmatched = len(available_bundles) - len(recommendations)

        return response(200, {
            "success": True,
            "message": "Smart shelter matching completed successfully!",
            "totalAvailableBundles": len(available_bundles),
            "totalRecommendations": len(recommendations),
            "unmatchedBundles": unmatched,
            "recommendations": recommendations
        })

    except Exception as e:
        return response(500, {
            "success": False,
            "message": "Could not generate shelter matches.",
            "error": str(e)
        })


def lambda_handler(event, context):

    try:
        method = event.get("requestContext", {}).get(
            "http", {}
        ).get("method", "GET")

        if method == "OPTIONS":
            return response(200, {"message": "OK"})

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

        return response(400, {
            "success": False,
            "message": "Invalid action."
        })

    except Exception as e:
        return response(500, {
            "success": False,
            "error": str(e)
        })
