/**
 * Bot configuration.
 * item_id = item ID from GET /v1/item (see the SekaliPay dashboard / item endpoint).
 *
 * noteMode:
 *  - none        : product without a note
 *  - h2h         : note is a plain string (game User ID / destination number)
 *  - open_denom  : note = JSON {"target":"...","provider_qty":10000}
 *  - smm         : note = JSON {"target":"...","opt_smm":[...],"comment_smm":"..."}
 *  - postpaid    : query bill via /v1/trx/inquiry first, then pay with inquiry_token
 */
module.exports = {
  // Preferred channel order key (code comes from /v1/balance/channels)
  PREFERRED_CHANNEL: 'QRIS_CUSTOM',

  // Catalog shown on the /beli buttons
  ITEMS: [
    {
      id: 123,
      label: 'PUBG Mobile - 60 UC',
      noteMode: 'h2h',
      targetLabel: 'User ID PUBG',
      quantity: 1,
      fallbackPrice: 2700, // fallback only when the item endpoint cannot be read yet
    },
    {
      id: 2451,
      label: 'Dana Open Denom (isi nominal sendiri)',
      noteMode: 'open_denom',
      targetLabel: 'Nomor tujuan (Dana/e-wallet)',
      qtyLabel: 'Nominal rupiah yang dikirim (provider_qty)',
      quantity: 1,
    },
    {
      id: 1725,
      label: 'Instagram Followers 100',
      noteMode: 'smm',
      targetLabel: 'Link postingan / username target SMM',
      quantity: 100,
    },
    {
      id: 1234,
      label: 'IndiHome / Telkom (pasca bayar)',
      noteMode: 'postpaid',
      targetLabel: 'ID Pelanggan IndiHome',
      quantity: 1,
    },
  ],
};
