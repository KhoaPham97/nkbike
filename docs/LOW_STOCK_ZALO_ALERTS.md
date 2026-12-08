# Low-stock Zalo group alerts

## Runtime configuration

Set these secrets on the single primary Render backend service only:

- `ENABLE_BACKGROUND_JOBS=true` (existing scheduler gate; keep disabled on secondary deployments)
- `ZALO_OA_ACCESS_TOKEN=<OA access token>`
- `ZALO_GROUP_ID=<GMF group ID>`

Do not commit access tokens to Git. The app sends text messages through the Zalo OA GMF endpoint
`POST https://openapi.zalo.me/v3.0/oa/group/message`.

## Zalo-side prerequisites

1. Create/verify a Zalo Official Account (OA).
2. Enable/create an OA Group Chat (GMF) and add the OA to that group.
3. Create/link a Zalo App and grant the required group-management / group-message permissions.
4. Obtain a valid OA access token and the GMF group ID.
5. Add the two secrets above to Render and redeploy.

The OA group API requires the app to have group-management permission. See:
- https://docs.zaloplatforms.com/docs/OA/nhom-chat-gmf/tin-nhan/text_message
- https://oa.zalo.me/home/documents/guides/Khoi-tao-ung-dung-va-cap-quyen_117071366476220195

## Behavior

- The checker runs every five minutes, and once at backend startup.
- Available stock is calculated as physical quantity minus reserved quantity.
- Each product or variant has its own integer threshold.
- One alert is generated when a configured row crosses from above threshold to at/below threshold.
- Replenishing above threshold rearms the next alert.
- If Zalo credentials are missing, events are saved as `pending_setup`; API failures are saved as `failed`.
- The job starts only when the existing `ENABLE_BACKGROUND_JOBS` gate is enabled.
