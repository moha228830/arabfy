# جدول الصلاحيات

<!-- مولَّد: لا يُعدَّل باليد. لتحديثه: UPDATE_PERMISSIONS=1 ثم تشغيل test/platform/scopes.test.ts -->

كل شيء ممنوع ما لم يُسمح به (القسم 8). الخانة تُحسب من قاموس النطاقات الواحد في `src/kernel/actor.ts` ومن مجموعات كل نوع فاعل في `src/kernel/permissions.ts`.

- `owner`: كل النطاقات في متجره.
- `staff:<مجموعة>`: نطاقات المجموعة (`STAFF_GROUPS`) ومعها القراءة التي تلزم كل كتابة. `staff` (إدارة الأعضاء) لا تملكه مجموعة.
- `ai_job`: ما تترجمه نطاقات مهمة البناء الثلاثة (`theme` و`catalog` و`content`) إلى القاموس الواحد، وهي أعلى ما تحمله مهمة. رمز المهمة الفعلي يحمل مجموعة جزئية من هذا بحسب صلاحية صاحب الطلب.
- `platform_admin`: القراءة في كل متجر للدعم والمراجعة. أفعال المنصة (إيقاف متجر، قبول ظهوره) مسارات `platform_admin` في `/v1/admin` لا نطاقات متجر.
- `api_key`: مفتاح API (القسم 18.12): ما يختاره المالك من كل النطاقات عدا الموظفين والاستوديو. بعض المسارات مغلقة على المفاتيح مهما كانت نطاقاتها (خانتها «ممنوع» في جدول المسارات).
- `app`: لا نطاقات حتى يُثبَّت تطبيق بإذن التاجر. لا يصل إلى أي مسار.

## النطاقات حسب نوع الفاعل

| النطاق | `owner` | `staff:catalog` | `staff:orders` | `staff:content` | `staff:theme` | `staff:settings` | `staff:reports` | `staff:marketing` | `ai_job` | `platform_admin` | `app` | `api_key` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `read_products` | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `write_products` | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_inventory` | مسموح | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `write_inventory` | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_content` | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `write_content` | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_themes` | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `write_themes` | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `read_orders` | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `write_orders` | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_customers` | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `write_customers` | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_settings` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `write_settings` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_staff` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `write_staff` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `read_studio` | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `write_studio` | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `read_traffic` | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `write_traffic` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `read_marketing` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `write_marketing` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `read_reports` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `read_activity` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `write_payments` | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |

## مسارات المتجر

| المسار (النطاق) | `owner` | `staff:catalog` | `staff:orders` | `staff:content` | `staff:theme` | `staff:settings` | `staff:reports` | `staff:marketing` | `ai_job` | `platform_admin` | `app` | `api_key` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `DELETE /v1/stores/:storeId/apps/:appId` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `DELETE /v1/stores/:storeId/catalog/fields/:defId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/catalog/products/:productId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/catalog/products/:productId/images/:imageId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/content/form-submissions/:submissionId` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/content/types/:handle` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/content/types/:handle/entries/:entryId` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/coupons/:couponId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/delivery-zones/:zoneId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/inventory/variants/:variantId/levels` (`write_inventory`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/affiliates/:affiliateId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/affiliates/:affiliateId/link` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/campaigns/:campaignId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/gift-card-products/:productId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/offers/:offerId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/marketing/reviews/:reviewId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/media/:mediaId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/members/:accountId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `DELETE /v1/stores/:storeId/sales/blocklist/:entryId` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/waybill` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/sales/segments/:segmentId` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/shipping/pickup/:locationId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/shipping/zones/:zoneId/areas/:areaId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/shipping/zones/:zoneId/methods/:methodId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/staff/invites/:inviteId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `DELETE /v1/stores/:storeId/staff/roles/:roleId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `DELETE /v1/stores/:storeId/theme-editor/draft` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `DELETE /v1/stores/:storeId/webhooks/:endpointId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/abandoned-carts` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/activity-log` (`read_activity`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/activity-log/filters` (`read_activity`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/api-keys` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/apps` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/apps/:appId` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/catalog/collections` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/fields` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/handles/:handle` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/products` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/products/:productId` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/products/:productId/addons` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/products/:productId/fields` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/catalog/search` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/checkout-settings` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/form-submissions` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/types` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/types/:handle` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/types/:handle/entries` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/types/:handle/entries/:entryId` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/content/types/:handle/form` (`read_content`) | مسموح | ممنوع | ممنوع | مسموح | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/coupons` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/coupons/:couponId` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/delivery-zones` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/delivery-zones/:zoneId` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/einvoice/attention` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/einvoice/status` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/einvoice/submissions` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/einvoice/unit` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/export/orders` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/export/products` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/export/shoppers` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/inventory/locations` (`read_inventory`) | مسموح | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/inventory/variants/:variantId` (`read_inventory`) | مسموح | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/inventory/variants/:variantId/movements` (`read_inventory`) | مسموح | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/affiliate-settings` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/affiliates` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/affiliates/:affiliateId/statement` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/campaigns` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/campaigns/:campaignId` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/campaigns/:campaignId/preview` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/confirmation-settings` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/confirmations` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/confirmations/:orderId` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/gift-card-products` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/gift-cards` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/gift-cards/:cardId` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/loyalty` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/loyalty/customers/:customerId` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/loyalty/top` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/offers` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/orders/:orderId/gift-cards` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/pixels` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/reviews` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/reviews/settings` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/marketing/whatsapp` (`read_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/media` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/members` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/notifications` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/overview` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/payment-methods` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/plan` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/policies` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/policies/:kind` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/profile` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/carriers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/collections` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/discounts` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/list-orders` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/list-products` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/list-shoppers` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/payments` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/products` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/refunds` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/sales` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/tax` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/top-customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/report-exports/variants` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/carriers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/collections` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/discounts` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/payments` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/products` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/refunds` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/sales` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/tax` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/top-customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/reports/variants` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/blocklist` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/carrier-settlements` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/credit-notes` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/credit-notes/:noteId` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/credit-notes/:noteId/print` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/customers` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/customers/:customerId` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/invoices` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/invoices/:invoiceId` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/invoices/:invoiceId/print` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/customer` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/documents` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/history` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/payments` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/returns` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/sheet` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/label` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/:orderId/whatsapp` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/orders/to-collect` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/segments` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/sales/settings` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/shipping/pickup` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/shipping/slots` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/shipping/zones/:zoneId/areas` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/shipping/zones/:zoneId/methods` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/staff/roles` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/staff/team` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/tax/product-classes` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/tax/settings` (`read_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/theme-editor` (`read_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/theme-editor/changes` (`read_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/theme-editor/history` (`read_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/theme-editor/presets` (`read_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/traffic/report` (`read_traffic`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `GET /v1/stores/:storeId/webhooks` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `GET /v1/stores/:storeId/webhooks/:endpointId/deliveries` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PATCH /v1/stores/:storeId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PATCH /v1/stores/:storeId/catalog/collections/:collectionId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/catalog/fields/:defId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/catalog/products/:productId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/catalog/products/:productId/images/:imageId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/catalog/products/:productId/variants/:variantId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/sales/customers/:customerId` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/shipping/slots/:slotId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PATCH /v1/stores/:storeId/webhooks/:endpointId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/api-keys` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/api-keys/:keyId/revoke` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/apps/:appId/enable` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/apps/:appId/install` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/apps/:appId/pause` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/apps/:appId/resume` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/catalog/collections` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/collections/:collectionId/fields` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/:productId/archive` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/:productId/duplicate` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/:productId/images` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/:productId/publish` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/:productId/variants/generate` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/bulk` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/catalog/products/import` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/close` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/content/types` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/content/types/:handle/entries` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/coupons` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/delivery-zones` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/einvoice/unit/activate` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/einvoice/unit/checks` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/einvoice/unit/csid` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/einvoice/unit/renew` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/inventory/reservations` (`write_inventory`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/inventory/reservations/:orderId/release` (`write_inventory`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/inventory/variants/:variantId/levels/adjust` (`write_inventory`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/affiliates` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/affiliates/:affiliateId/link` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/affiliates/:affiliateId/payouts` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/campaigns` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/campaigns/:campaignId/pause` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/campaigns/:campaignId/resume` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/campaigns/:campaignId/send` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/campaigns/:campaignId/test` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/confirmations/:orderId/resend` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/gift-cards` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/gift-cards/:cardId/disable` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/loyalty/customers/:customerId/adjustments` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/offers` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/offers/:offerId/activate` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/offers/:offerId/pause` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/reviews/:reviewId/approve` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/reviews/:reviewId/hide` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/marketing/reviews/:reviewId/reply` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/media` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/members` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/notifications/read` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/pause` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/plan/upgrade-request` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/reopen` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/report-exports/carriers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/collections` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/discounts` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/list-orders` (`read_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/list-products` (`read_products`) | مسموح | مسموح | مسموح | ممنوع | مسموح | ممنوع | ممنوع | مسموح | مسموح | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/list-shoppers` (`read_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/payments` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/products` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/refunds` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/sales` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/tax` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/top-customers` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/report-exports/variants` (`read_reports`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/resume` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/sales/blocklist` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/carrier-settlements` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/cancel` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/collect` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/confirm` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/deliver` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/fail` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/prepare` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/refunds` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/reject` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/retry` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/return` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/return-to-merchant` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/returns` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/returns/:returnId/approve` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/returns/:returnId/receive` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/returns/:returnId/refuse` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/ship` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/back` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/collect-cash` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/deliver` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/fail` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/merge` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/prepare` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/retry` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/ship` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/split` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/tracking/refresh` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/uncollect-cash` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/undeliver` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/shipments/:shipmentId/waybill` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/uncollect` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/orders/:orderId/undeliver` (`write_orders`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/segments` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/sales/shoppers/erase` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/shipping/pickup` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/shipping/slots` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/shipping/zones/:zoneId/areas` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/shipping/zones/:zoneId/methods` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/staff/invites` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/staff/roles` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/theme-editor/preset` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/theme-editor/preview` (`read_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | مسموح | ممنوع | مسموح |
| `POST /v1/stores/:storeId/theme-editor/publish` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/theme-editor/restore` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/theme-editor/uploads` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/theme-media` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |
| `POST /v1/stores/:storeId/webhooks` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/webhooks/:endpointId/deliveries/:deliveryId/resend` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/webhooks/:endpointId/rotate-secret` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `POST /v1/stores/:storeId/webhooks/:endpointId/test` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/apps/:appId/settings` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/catalog/collections/:collectionId/products` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/catalog/products/:productId/addons` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/catalog/products/:productId/fields` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/catalog/products/:productId/handle` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/catalog/products/:productId/images/order` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/catalog/products/:productId/options` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/checkout-settings` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/content/types/:handle` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/content/types/:handle/entries/:entryId` (`write_content`) | مسموح | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/coupons/:couponId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/delivery-zones/:zoneId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/einvoice/unit` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/inventory/variants/:variantId/levels` (`write_inventory`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/affiliate-settings` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/affiliates/:affiliateId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/campaigns/:campaignId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/confirmation-settings` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/gift-card-products/:productId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/loyalty` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/offers/:offerId` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/pixels` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/marketing/reviews/settings` (`write_marketing`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/members/:accountId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/payment-methods` (`write_payments`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/policies/:kind` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/profile` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/sales/segments/:segmentId` (`write_customers`) | مسموح | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/sales/settings` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/shipping/pickup/:locationId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/shipping/zones/:zoneId/methods/:methodId` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/staff/roles/:roleId` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/staff/security` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/starred` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/subdomain` (`write_staff`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع |
| `PUT /v1/stores/:storeId/tax/product-classes/:productId` (`write_products`) | مسموح | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/tax/settings` (`write_settings`) | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | ممنوع | ممنوع | مسموح |
| `PUT /v1/stores/:storeId/theme-editor/draft` (`write_themes`) | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | ممنوع | مسموح | ممنوع | ممنوع | مسموح |

## مسارات لا تخص متجرًا

| المسار | من يستدعيه |
| --- | --- |
| `DELETE /api/projects/:id/attachments` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `DELETE /api/projects/:id/delete` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `DELETE /v1/impersonation` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/account/email` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/auth/providers` | أي أحد بلا جلسة |
| `GET /api/examples` | أي أحد بلا جلسة |
| `GET /api/github` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/intake` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/integrations` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/me` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/model-tiers` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/notifications/whatsapp` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/plans` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/points` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/points/statement` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/pricing` | أي أحد بلا جلسة |
| `GET /api/projects` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/projects/:id/attachments` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/projects/:id/events` | أي أحد بلا جلسة |
| `GET /api/projects/:id/launch` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/projects/:id/slug` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/projects/:id/state` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/projects/:id/versions` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/sanono` | أي أحد بلا جلسة |
| `GET /api/sanono/:id` | أي أحد بلا جلسة |
| `GET /api/service-requests/mine` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /api/stacks` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /legal/:kind` | أي أحد بلا جلسة |
| `GET /legal/:lang/:kind` | أي أحد بلا جلسة |
| `GET /v1/account` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /v1/account/email` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /v1/account/mfa` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /v1/account/stores/:storeId/admin-access` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /v1/admin/allowlist` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/audit` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/health` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/jobs` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/me` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/metrics` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/metrics/product` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/plans` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/requests` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/stores` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/stores/:storeId` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/stores/:storeId/plan` | مدير المنصة من لوحة المدير |
| `GET /v1/admin/usage` | مدير المنصة من لوحة المدير |
| `GET /v1/apps/:storeId/:appId/notify` | أي أحد بلا جلسة |
| `GET /v1/impersonation` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `GET /v1/report-exports/:storeId/:exportId/file` | أي أحد بلا جلسة |
| `GET /v1/stores` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/account/email/start` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/account/email/verify` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/auth/codes` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/auth/login` | أي أحد بلا جلسة |
| `POST /api/auth/logout` | أي أحد بلا جلسة |
| `POST /api/auth/recover` | أي أحد بلا جلسة |
| `POST /api/auth/register` | أي أحد بلا جلسة |
| `POST /api/errors/client` | أي أحد بلا جلسة |
| `POST /api/projects` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/attachments` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/open` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/prompt` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/publish` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/rename` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/revert` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/slug` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/star` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/projects/:id/stop` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/sanono/:id/start` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /api/service-requests` | أي أحد بلا جلسة |
| `POST /api/service-requests/upload` | أي أحد بلا جلسة |
| `POST /api/stream-ticket` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/email/start` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/email/verify` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/logout` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/mfa/confirm` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/mfa/disable` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/mfa/start` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/password` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/account/recovery-codes` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/admin/allowlist` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/allowlist/remove` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/login` | أي أحد بلا جلسة |
| `POST /v1/admin/logout` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/requests/:requestId/status` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/stores/:storeId/approve` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/stores/:storeId/enter` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/stores/:storeId/leave` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/stores/:storeId/reinstate` | مدير المنصة من لوحة المدير |
| `POST /v1/admin/stores/:storeId/suspend` | مدير المنصة من لوحة المدير |
| `POST /v1/apps/:storeId/:appId/notify` | أي أحد بلا جلسة |
| `POST /v1/invites/accept` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/invites/preview` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `POST /v1/payments/:storeId/:method/notify` | أي أحد بلا جلسة |
| `POST /v1/stores` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `PUT /api/projects/:id/launch` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `PUT /api/projects/:id/tier` | حساب مسجّل (التاجر؛ حساب عادي حتى لو كان مديرًا) |
| `PUT /v1/admin/cap` | مدير المنصة من لوحة المدير |
| `PUT /v1/admin/signup-mode` | مدير المنصة من لوحة المدير |
| `PUT /v1/admin/stores/:storeId/plan` | مدير المنصة من لوحة المدير |
