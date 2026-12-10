# OpenAI-Next public pricing evidence

**Observed:** 2026-11-18 (Asia/Shanghai runtime snapshot). This is read-only public research; no credentials were used. The report records the live public endpoints and public frontend source observed at that time. Pricing/status can change.

## Finding

The public API expresses text-token prices as ratios, but the endpoints and pricing frontend do **not** establish a definitive USD-per-million-token price for the five candidate models without an account's billing group multiplier. In the standard quota scheme implied by the frontend's displayed unit of 500,000 quota points per currency unit, and only if the applicable group multiplier is 1, the arithmetic is:

- input: `model_ratio × 2 USD per million input tokens`
- output: `model_ratio × completion_ratio × 2 USD per million output tokens`

The ×2 figures above assume the conventional quota formula in which one million input tokens consume `model_ratio × 1,000,000` quota points, with 500,000 quota points per USD display unit. This token-to-quota formula was not independently confirmed from the gateway's runtime estimator, so the table remains a conditional estimate. `completion_ratio` multiplies output tokens. The inspected frontend confirms `quota_per_unit` is a display-unit setting and only uses `price` as a display conversion rate when `quota_display_type == "CNY"`; it does not provide an authenticated user's group multiplier or prove the backend's runtime multiplier for a specific key.

Consequently the numbers below are conditional standard-unit conversions, **not an exact end-user bill**. Any applicable group multiplier scales them. Cache-hit and other modalities also have separate ratios and are outside this plain input/output calculation.

## Candidate model ratios and conditional USD rates

Source records are from [`/api/pricing`](https://api.openai-next.com/api/pricing), with `quota_type: 0`, meaning ratio-based billing in the frontend parser. Figures below assume default group multiplier 1 and 500,000 quota points per USD display unit, per the public status/frontend evidence.

| Model | model_ratio | completion_ratio | Conditional input USD / 1M | Conditional output USD / 1M | Public enable_groups |
|---|---:|---:|---:|---:|---|
| `gpt-4o-mini` | 0.075 | 4 | $0.15 | $0.60 | Agent, OpenAI_guan, Reverse, default |
| `gpt-4.1-mini` | 0.2 | 4 | $0.40 | $1.60 | Agent, OpenAI_guan, Reverse, default |
| `gpt-5-mini` | 0.125 | 8 | $0.25 | $2.00 | Agent, OpenAI_guan, default |
| `deepseek-chat` | 0.281 | 2 | $0.562 | $1.124 | China_model, Reverse, default |
| `gemini-2.5-flash-lite` | 0.05 | 4 | $0.10 | $0.40 | Agent, default |

The API also reports `cache_ratio` values (0.5, 0.25, 0.1, 0.25, 0.1 respectively), but they are not applied in the table. The Gemini record additionally contains image/audio-specific ratios. Use the appropriate modality/cache formula for those requests rather than the text-only values above.

## Formula and source evidence

1. [`GET https://api.openai-next.com/api/status`](https://api.openai-next.com/api/status) returned `quota_per_unit: 500000`, `quota_display_type: "USD"`, `price: 5`, `usd_exchange_rate: 7.3`, `custom_currency_exchange_rate: 1`, and `display_in_currency: true`. It also has `stripe_unit_price: 8`.
2. The public account frontend HTML at [`https://api.openai-next.com/`](https://api.openai-next.com/) loads `/static/js/main.071690ef.js`. In that public bundle's `4412e3` currency helper, the frontend reads `quota_display_type` (defaulting to USD) and `quota_per_unit` (fallback 500,000); for type `CNY` it returns `rate: status.price || 7`; for `CUSTOM` it returns `custom_currency_exchange_rate || 1`; otherwise it returns USD with rate 1. This is display-currency selection, not the token model-price formula. Since the observed type is USD, `price: 5` is not used by that helper as a USD token-price multiplier. Its coexistence with top-up fields (including `stripe_unit_price`) is another reason not to interpret it as a per-token price. The public data alone does not document the commercial purpose of `price` in every flow.
3. The public NextLabs model detail page at [`https://labs.openai-next.com/models/gpt-4o-mini`](https://labs.openai-next.com/models/gpt-4o-mini) loads `/_next/static/chunks/app/%5Blang%5D/(docs)/models/%5Bid%5D/page-857c33f1fbbaf420.js`. Its pricing-data parser maps `/api/pricing` entries as follows: if `quota_type === 1`, use `model_price` as `perRequest`; if `quota_type === 0` and `model_ratio` is numeric, store `ratio = model_ratio`, and, when numeric, `completionRatio = completion_ratio`. It also separately parses fixed prices and billing modes. This confirms that `model_price` is not the ratio-mode token price.
4. The NextLabs pricing UI calls a separate estimator (`a3` in its pricing module) with the model, selected platform, parameter values, and parsed price record, then reads its `usd` result. The relevant calculation module is bundled in an additional chunk; no inspected public pricing API field supplies the end-user group multiplier. The estimate is not evidence of an account-specific charge unless its group basis is known.
5. [`https://openai-next.com/models/`](https://openai-next.com/models/) describes its model index as a documented catalog and directs readers to model API references for parameter/pricing details. The pricing API provides broader live availability and ratio data, including `enable_groups`.

## Interpretation and limits

- `quota_per_unit = 500000` is consistent with the unit conversion above; it is not by itself a complete bill formula. A group multiplier, if applied, must be included as a separate factor.
- The `enable_groups` array advertises which named groups may use each model. It does **not** expose the group's billing multiplier. The public status response also has `AutoGroups: ""` and `DefaultUseAutoGroupEnabled: false`, but neither reveals the user's selected group or its ratio.
- Do not assert the $/million values in the table as exact account charges. For a known multiplier `G`, multiply each listed input/output value by `G`; if other pricing rules (fixed-price variants, tiered expressions, caching, or modality ratios) apply, evaluate those instead.
- The sampled status has `price: 5`, but also says `quota_display_type: "USD"`; public frontend logic uses `price` only in its CNY display branch. Thus `5` is not evidence for five dollars per model ratio or any model's actual USD rate.
- This report makes no claims about current private account settings, credentialed documentation, or backend billing behavior beyond the publicly visible fields and frontend branches cited above.
