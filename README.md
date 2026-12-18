# BlanketRun frontend

A responsive, browser-based frontend starter for the BlanketRun winter-relief coordination platform.

## Files
- `index.html` — dashboard layout
- `styles.css` — responsive visual design
- `app.js` — API calls and Cognito Hosted UI (authorization-code + PKCE) starter

## Important before connecting
1. Open `app.js`.
2. Set `API_URL` to the **BlanketRunApi Lambda Function URL**.
3. For browser sign-in, create a **new Cognito Single-page application (SPA) app client** in the same User Pool. Do not put a Traditional web app client secret in browser JavaScript.
4. Configure a Cognito domain.
5. Add the exact deployed frontend URL as an allowed callback and sign-out URL in Cognito. For local testing, use the URL actually serving the page, e.g. `http://localhost:8000/`.
6. Set `COGNITO_DOMAIN` and `CLIENT_ID` in `app.js`.

## Critical security note
The current Lambda Function URL was configured with Auth type `NONE`. Cognito sign-in in this frontend does **not** automatically protect Lambda API calls. Before real users or real personal data are used, update the backend to validate Cognito JWT access tokens and enforce roles/permissions. Also redact handover codes from public API responses and restrict CORS to the deployed frontend origin.

## API compatibility note
The UI expects `getStats`, `getActivityLogs`, `getMatches`, and a board response containing an array of records. If your `getBoard` response uses a different property name or the API dispatcher uses a different method convention, adjust the parsing in `refresh()` after checking a real Lambda response. The starter does not invent or modify your existing backend.
