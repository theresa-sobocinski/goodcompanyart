// Server-owned branding only. Never merge Checkout branding/support from request JSON.
export function checkoutBranding(env = process.env) {
  const settings = { display_name: 'Companion Piece', background_color: '#ffffff', button_color: '#151515', border_style: 'rectangular' };
  const file = env.STRIPE_CHECKOUT_LOGO_FILE_ID;
  if (typeof file === 'string' && /^file_[A-Za-z0-9]+$/.test(file)) settings.logo = { type: 'file', file };
  const support = env.COMMERCE_SUPPORT_EMAIL;
  return { branding_settings: settings,
    ...(typeof support === 'string' && /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(support) && support.length <= 254
      ? { custom_text: { submit: { message: `Questions? Contact ${support}.` } } } : {}) };
}