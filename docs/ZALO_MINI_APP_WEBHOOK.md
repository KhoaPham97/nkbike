# Zalo Mini App identity and consent-revocation webhook

## Endpoints

- `POST https://nkbike.onrender.com/api/zalo-mini-app/identity/link` — link the currently logged-in customer to their Zalo identity.
- `POST https://nkbike.onrender.com/api/zalo-mini-app/webhook` — receive Zalo consent-revocation events.

Configure the webhook URL in Zalo App Management → Open APIs → Manage APIs → Webhook URL.

## Required Render environment variables

- `ZALO_MINI_APP_ID=3738138364586079629`
- `ZALO_MINI_APP_API_KEY=<API Key copied from this Zalo Mini App>`
- `JWT_SECRET=<same secret used by customer login>`

Never put the Zalo API Key or customer JWT secret in the frontend or GitHub. Set them only in Render Environment.

## Identity linking

1. The customer signs in using the existing `POST /api/customers/login` endpoint and receives a customer JWT.
2. In the Account/Profile page, the customer enters their existing Nhật Khang Bike username and password. The Mini App obtains `getAccessToken()` and `getUserID()` from ZMP SDK after login.
3. Send both values to `/api/zalo-mini-app/identity/link` with the customer JWT in `Authorization: Bearer ...`.
4. The backend resolves the user identity from Zalo Graph using the Access Token; it does not trust the browser-supplied UID alone.
5. A unique sparse index prevents one Zalo UID from being linked to multiple customer records.

The helper `src/utils/zaloIdentity.ts` in the Mini App repository performs this request. It must be called after customer login, while the customer JWT is available. The Mini App now includes a customer login panel in the Account/Profile page. After a successful login, it stores the customer JWT and basic customer display data in Zalo nativeStorage, then attempts identity linking automatically. If linking fails, the signed-in customer can retry from the same panel. Guest users must sign in before their existing customer profile can be linked.

## Revocation handling

- Verifies `X-ZEvent-Signature` using Zalo's documented SHA-256 algorithm.
- Stores each event idempotently.
- If a linked customer is found, removes the active UID link and marks the customer `pending_review`; the webhook event becomes `pending_data_erasure`.
- If no customer is linked, the event remains `pending_identity_match`.

The webhook does not automatically delete customer or order records. It preserves financial/order history and flags the profile for controlled privacy review. Erasure/anonymization must distinguish personal data from records that must be retained under applicable law.

## Zalo references

- SDK API index: https://miniapp.zaloplatform.com/docs/api/
- Webhook event: https://docs.zaloplatforms.com/docs/MA/openApis/open/webhook/eventRevokeAndRemoveUserData
- Signature verification: https://docs.zaloplatforms.com/docs/MA/openApis/open/webhook/verifysignature
