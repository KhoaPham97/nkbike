# Zalo Mini App consent-revocation webhook

## Endpoint

`POST https://nkbike.onrender.com/api/zalo-mini-app/webhook`

Configure the same URL in Zalo App Management → Open APIs → Manage APIs → Webhook URL.

## Required Render environment variables

- `ZALO_MINI_APP_ID=3738138364586079629`
- `ZALO_MINI_APP_API_KEY=<API Key copied from this Zalo Mini App>`

Do not put the API Key in the frontend, source code, GitHub, or a request body. Add it only to the Render backend environment and redeploy.

## Behavior

- Verifies `X-ZEvent-Signature` using Zalo's documented SHA-256 algorithm: sort payload keys alphabetically, concatenate their values (JSON-stringifying object values), append the Mini App API Key, then SHA-256 hex digest.
- Accepts `user.revoke.consent` only for the configured Mini App ID.
- Persists the verified event in MongoDB with a unique event key, so Zalo retries are idempotent.
- Returns HTTP 200 for a verified new event or duplicate event.

## Important data-erasure limitation

The current Zalo Mini App source does not persist a Zalo Mini App `userId` alongside its customer/order records. Therefore, the webhook stores a verified revocation request as `pending_identity_match`; it deliberately does not guess which customer or phone-number orders belong to that Zalo user and does not delete unrelated customer/order data.

Before claiming automatic erasure is complete, implement and test a trusted identity-linking flow that stores the Zalo `userId` with the relevant customer record, then process pending revocation events to erase/anonymize the linked personal data while retaining records that must legally be kept. The current webhook is a secure receiver and durable intake queue, not yet an automatic erasure pipeline.

## Zalo references

- Event payload: https://docs.zaloplatforms.com/docs/MA/openApis/open/webhook/eventRevokeAndRemoveUserData
- Signature verification: https://docs.zaloplatforms.com/docs/MA/openApis/open/webhook/verifysignature
