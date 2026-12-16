import React from 'react';
import { Html, Head, Preview, Body, Container, Section, Row, Column, Text, Heading, Img, Hr, Button, Link } from '@react-email/components';
import { render } from '@react-email/render';
import { ShippingLayout } from './shipping.mjs';

const h = React.createElement;
export const subjects = {
  confirmation: 'Your order with The Companion Piece is confirmed!',
  shipping: 'Your artwork is on its way!',
  delivery: 'Your artwork has arrived!',
  digital: 'Your digital artwork is ready!',
};
const textStyle = { color: '#111111', fontSize: '15px', lineHeight: '24px', margin: '12px 0' };
const money = value => Number.isSafeInteger(value) ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value / 100) : 'Not available';
const frames = { oak: 'Natural oak', black: 'Black oak', white: 'White oak', dark: 'Dark oak', 'metal-black': 'Black metal', 'metal-white': 'White metal', 'metal-silver': 'Silver metal', 'metal-gold': 'Gold metal' };
function Artwork({ item }) {
  return h(Section, { style: { padding: '20px 0' } },
    item.thumbnailUrl ? h(Img, { src: item.thumbnailUrl, alt: `${item.designName || 'Personalized artwork'}${item.petName ? ` for ${item.petName}` : ''}`, width: '160', style: { maxWidth: '100%', height: 'auto', display: 'block', marginBottom: '16px' } }) : null,
    h(Text, { style: { ...textStyle, fontWeight: 'bold' } }, item.designName || 'Personalized artwork'),
    h(Text, { style: textStyle }, [item.digitalOnly ? 'Digital artwork' : [item.size ? `${item.size} in` : null, frames[item.frame] || item.frameFinish || item.frame].filter(Boolean).join(' · '), `Qty ${item.quantity}`].filter(Boolean).join(' · ')),
    item.digitalAddon ? h(Text, { style: textStyle }, 'Digital artwork included') : null);
}
function ConfirmationLayout({ data, supportEmail }) {
  const muted = { ...textStyle, color: '#666666', margin: '4px 0' };
  const divider = { borderColor: '#e5e5e5', margin: '28px 0' };
  const heading = { color: '#171717', fontSize: '22px', lineHeight: '30px', fontWeight: 'bold', margin: '0 0 16px' };
  const fullButton = { display: 'block', boxSizing: 'border-box', width: '100%', textAlign: 'center', backgroundColor: '#171717', color: '#ffffff', padding: '16px 0', fontSize: '16px', textDecoration: 'none' };
  const address = data.shippingAddress?.address ? { ...data.shippingAddress.address, name: data.shippingAddress.name } : data.shippingAddress || {};
  const country = (address.country || address.countryCode) === 'US' ? 'United States' : address.country || address.countryCode;
  const locality = [address.city, [address.state, address.zipcode || address.postalCode || address.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const addressLines = [address.name, address.street1 || address.line1, address.street2 || address.line2, locality, country].filter(Boolean);
  const firstName = (data.customerName || address.name || '').trim().split(/\s+/)[0];
  const purchasedDigital = item => item.digitalAddon === true
    && Number.isSafeInteger(item.digitalAddonPriceCents) && item.digitalAddonPriceCents > 0;
  const downloads = (data.digitalDownloads || []).filter(download =>
    typeof download.artworkVersionId === 'string' && download.artworkVersionId.length > 0
    && data.readyDigitalVersionIds?.includes(download.artworkVersionId)
    && data.items?.some(item => purchasedDigital(item) && item.artworkVersionId === download.artworkVersionId));
  const totals = [['Subtotal', data.subtotalCents], ['Shipping', data.shippingCents],
    ...(Number.isSafeInteger(data.discountCents) && data.discountCents > 0 ? [['Discounts', -data.discountCents]] : []), ['Tax', data.taxCents]];
  return h(Html, { lang: 'en' }, h(Head), h(Preview, null, subjects.confirmation),
    h(Body, { style: { backgroundColor: '#ffffff', fontFamily: 'Arial, Helvetica, sans-serif', color: '#171717', margin: '0', padding: '0' } },
      h(Container, { style: { width: '100%', maxWidth: '600px', margin: '0 auto' } },
        h(Section, { style: { padding: '36px 24px' } },
          h(Text, { style: { fontFamily: 'Georgia, Times New Roman, serif', fontSize: '30px', letterSpacing: '-0.8px', margin: '0 0 32px' } }, 'The Companion Piece'),
          h(Heading, { as: 'h1', style: heading }, 'Your order is confirmed.'),
          h(Text, { style: { ...textStyle, color: '#444444', margin: '0 0 16px' } },
            `Thank you${firstName ? `, ${firstName}` : ''}. ${data.digitalOnly ? 'Your favorite face is becoming a work of art. We’ll be in touch when your digital artwork is ready.' : "Soon, your favorite face will have a place on your wall. We'll be in touch as soon as your order ships."}`),
          h(Row, { style: { marginBottom: '16px' } },
            h(Column, null, h(Text, { style: { ...textStyle, margin: '0' } }, `Order #${String(data.orderNumber).replace(/^#/, '')}`)),
            h(Column, { align: 'right' }, h(Text, { style: { ...muted, fontSize: '13px', textAlign: 'right', margin: '0' } }, new Date(data.createdAt).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })))),
          h(Hr, { style: divider }),
          h(Heading, { as: 'h2', style: { ...heading, fontSize: '17px', fontWeight: 'normal' } }, 'Order summary'),
          ...(data.items || []).map((item, index) => h(Section, { key: index, style: { padding: '0 0 20px' } },
            h(Row, null,
              item.thumbnailUrl ? h(Column, { width: '88', style: { width: '88px', verticalAlign: 'top', paddingRight: '14px' } },
                h(Img, { src: item.thumbnailUrl, alt: `${item.designName || 'Personalized artwork'}${item.petName ? ` for ${item.petName}` : ''}`, width: '74', style: { width: '74px', maxWidth: '100%', height: 'auto', display: 'block' } })) : null,
              h(Column, { style: { verticalAlign: 'top' } },
                h(Text, { style: { ...textStyle, fontWeight: 'bold', margin: '0 0 4px', lineHeight: '22px' } }, item.designName || 'Personalized artwork'),
                h(Text, { style: muted }, item.digitalOnly ? 'Digital artwork' : [item.size ? `${item.size} in` : null, frames[item.frame] || item.frameFinish || item.frame].filter(Boolean).join(' · ')),
                h(Text, { style: muted }, `Quantity: ${item.quantity}`),
                purchasedDigital(item) ? h(Text, { style: muted }, 'Digital copy included') : null),
              Number.isSafeInteger(item.linePayableCents) ? h(Column, { align: 'right', style: { verticalAlign: 'top', paddingLeft: '8px', width: '75px' } },
                h(Text, { style: { ...textStyle, textAlign: 'right', margin: '0', whiteSpace: 'nowrap' } }, money(item.linePayableCents))) : null))),
          h(Hr, { style: divider }),
          ...totals.map(([label, cents]) => h(Row, { key: label },
            h(Column, null, h(Text, { style: { ...muted, margin: '6px 0', fontSize: '14px' } }, label)),
            h(Column, { align: 'right' }, h(Text, { style: { ...textStyle, margin: '6px 0', fontSize: '14px', textAlign: 'right' } }, money(cents))))),
          h(Hr, { style: divider }),
          h(Text, { style: { ...textStyle, fontWeight: 'bold', margin: '0' } }, 'Total paid'),
          h(Text, { style: { ...textStyle, fontSize: '18px', fontWeight: 'bold', margin: '0' } }, money(data.totalCents)),
          addressLines.length && !data.digitalOnly ? h(Section, null,
            h(Hr, { style: divider }), h(Heading, { as: 'h2', style: heading }, 'Shipping address'),
            ...addressLines.map((line, index) => h(Text, { key: index, style: { ...muted, margin: '0' } }, line)),
            data.estimatedDelivery ? h(Text, { style: muted }, `Estimated delivery: ${data.estimatedDelivery}`) : null) : null,
          downloads.length ? h(Section, { style: { backgroundColor: '#f5f5f3', marginTop: '24px', padding: '20px' } },
            h(Heading, { as: 'h2', style: heading }, 'A little something for now.'),
            h(Text, { style: { ...muted, margin: '0 0 16px' } }, data.digitalOnly ? 'Your digital artwork is ready to enjoy.' : 'Your digital artwork is ready to enjoy while you wait for your framed piece.'),
            ...downloads.map((item, index) => h(Section, { key: index, style: { marginTop: index ? '12px' : '0' } },
              h(Button, { href: item.downloadUrl, style: { ...fullButton, backgroundColor: '#f5f5f3', color: '#171717', border: '1px solid #171717' } }, downloads.length === 1 ? 'Download artwork' : `Download ${item.designName || 'artwork'}`))),
            data.digitalDownloadNote ? h(Text, { style: { ...muted, fontSize: '13px', marginTop: '12px' } }, data.digitalDownloadNote) : null) : null,
          h(Hr, { style: { ...divider, marginTop: '32px' } }),
          h(Section, { style: { textAlign: 'center', paddingTop: '8px' } },
            h(Text, { style: { ...textStyle, fontWeight: 'bold', fontSize: '17px' } }, 'Need a hand?'),
            h(Text, { style: muted }, h(Link, { href: `mailto:${supportEmail}`, style: { color: '#666666', textDecoration: 'underline' } }, supportEmail)),
            h(Text, { style: muted }, h(Link, { href: 'https://thecompanionpiece.com', style: { color: '#666666', textDecoration: 'none' } }, 'thecompanionpiece.com')))))));
}
export function TransactionalEmail({ kind, data, supportEmail }) {
  if (kind === 'confirmation') return h(ConfirmationLayout, { data, supportEmail });
  if (kind === 'shipping') return h(ShippingLayout, { data, supportEmail, subject: subjects.shipping });
  if (kind === 'delivery') return h(ShippingLayout, { data, supportEmail, subject: subjects.delivery, delivered: true });
  const address = data.shippingAddress?.address ? { ...data.shippingAddress.address, name: data.shippingAddress.name } : data.shippingAddress || {};
  const addressLines = [address.name, address.street1 || address.line1, address.street2 || address.line2,
    [address.city, address.state, address.zipcode || address.postalCode || address.postal_code].filter(Boolean).join(' '), address.country].filter(Boolean);
  return h(Html, { lang: 'en' }, h(Head), h(Preview, null, subjects[kind]),
    h(Body, { style: { backgroundColor: '#ffffff', color: '#111111', fontFamily: 'Arial, Helvetica, sans-serif', margin: '0', padding: '0' } },
      h(Container, { style: { width: '100%', maxWidth: '600px', margin: '0 auto' } },
        h(Section, { style: { padding: '40px 24px' } },
          h(Text, { style: { fontFamily: 'Georgia, Times New Roman, serif', fontSize: '30px', letterSpacing: '-0.8px', color: '#000', margin: '0 0 40px' } }, 'The Companion Piece'),
          h(Heading, { as: 'h1', style: { fontSize: '25px', lineHeight: '34px', fontWeight: 'normal', margin: '0 0 24px' } }, subjects[kind]),
          data.sandbox ? h(Text, { style: textStyle }, 'Sandbox test only. No real charge, manufacturing or shipping.') : null,
          data.sandbox && data.testNotice ? h(Text, { style: textStyle }, data.testNotice) : null,
          data.customerName ? h(Text, { style: textStyle }, `Hello ${data.customerName},`) : null,
          h(Text, { style: textStyle }, `Order ${data.orderNumber}`),
          kind === 'shipping' ? h(Text, { style: textStyle }, 'Your personalized artwork has shipped. We can’t wait for you to see it in its new home.') : null,
          kind === 'shipping' && data.shipments?.some(shipment => shipment.trackingUrl) ? h(Text, { style: textStyle }, 'Follow its journey using the tracking link below. Tracking updates may take a little time to appear after shipping.') : null,
          kind === 'confirmation' ? h(Text, { style: textStyle }, new Date(data.createdAt).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' })) : null,
          h(Hr, { style: { borderColor: '#e8e8e8', margin: '24px 0' } }),
          ...(data.items || []).map((item, index) => h(Artwork, { key: index, item })),
          kind === 'confirmation' ? h(Section, null,
            h(Hr, { style: { borderColor: '#e8e8e8' } }),
            ...[['Subtotal', data.subtotalCents], ['Shipping', data.shippingCents], ...(Number.isSafeInteger(data.discountCents) && data.discountCents > 0 ? [['Discounts', -data.discountCents]] : []), ['Tax', data.taxCents], ['Total paid', data.totalCents]].map(([label, value]) =>
              h(Text, { key: label, style: { ...textStyle, fontWeight: label === 'Total paid' ? 'bold' : 'normal' } }, `${label}: ${money(value)}`)),
            addressLines.length && !data.digitalOnly ? h(Section, null, h(Text, { style: { ...textStyle, fontWeight: 'bold', fontSize: '17px', marginTop: '32px' } }, 'Shipping address'), ...addressLines.map((line, index) => h(Text, { key: index, style: { ...textStyle, margin: '0' } }, line))) : null,
            data.estimatedDelivery && !data.digitalOnly ? h(Text, { style: textStyle }, `Estimated delivery: ${data.estimatedDelivery}`) : null) : null,
          kind === 'shipping' ? h(Section, null, ...(data.shipments || []).map((shipment, index) => h(Section, { key: index },
            h(Text, { style: textStyle }, `${shipment.carrier || 'Carrier'} · ${shipment.trackingNumber}`),
            shipment.estimatedArrival ? h(Text, { style: textStyle }, `Estimated arrival: ${shipment.estimatedArrival}`) : null,
            shipment.trackingUrl ? h(Button, { href: shipment.trackingUrl, style: { backgroundColor: '#111111', color: '#fff', padding: '14px 24px', margin: '16px 0' } }, 'Track your order') : h(Link, { href: data.orderUrl, style: { color: '#111' } }, 'View shipping details')))) : null,
          kind === 'delivery' ? h(Section, null,
            h(Text, { style: textStyle }, 'Your order has arrived! Your personalized artwork has been delivered and is ready to make itself at home.'),
            h(Text, { style: textStyle }, 'Thank you for choosing The Companion Piece. We hope your artwork brings a little more joy to your space.'),
            h(Text, { style: textStyle }, 'If you haven’t received your order or anything isn’t quite right, reply to this email and we’ll be happy to help.')) : null,
          (kind === 'confirmation' || kind === 'digital') && data.digitalDownloads?.length ? h(Section, null,
            h(Heading, { as: 'h2', style: { fontSize: '20px', fontWeight: 'normal', margin: '24px 0 16px' } }, 'Download your artwork'),
            ...data.digitalDownloads.map((item, index) => h(Section, { key: index }, h(Button, {
              href: item.downloadUrl,
              style: { backgroundColor: '#111111', color: '#ffffff', padding: '14px 24px', margin: '8px 0 16px', fontSize: '15px', textDecoration: 'none' },
            }, `Download ${item.designName || 'your personalized artwork'}`))),
            h(Text, { style: textStyle }, data.digitalDownloadNote || (data.sandbox && data.testNotice ? 'Test links open a public sample only. No purchase or private download entitlement was created.' : 'These private links open your purchased high-resolution artwork without an account. They expire after 30 days.'))) : null,
          kind === 'digital' && !data.digitalDownloads?.length ? h(Section, null,
            h(Button, { href: data.orderUrl, style: { backgroundColor: '#111111', color: '#fff', padding: '14px 24px', margin: '24px 0' } }, 'Download your artwork'),
            h(Text, { style: textStyle }, 'Open your private order page to download your purchased artwork. Your link expires after 30 days.')) : null,
          h(Hr, { style: { borderColor: '#e8e8e8', margin: '32px 0 24px' } }),
          h(Text, { style: { ...textStyle, fontSize: '13px' } }, 'Questions? ', h(Link, { href: `mailto:${supportEmail}`, style: { color: '#111111' } }, supportEmail))))));
}
export const OrderConfirmationEmail = props => h(TransactionalEmail, { ...props, kind: 'confirmation' });
export const ShippingConfirmationEmail = props => h(TransactionalEmail, { ...props, kind: 'shipping' });
export const DeliveryConfirmationEmail = props => h(TransactionalEmail, { ...props, kind: 'delivery' });
export const DigitalArtworkReadyEmail = props => h(TransactionalEmail, { ...props, kind: 'digital' });
export async function renderTransactionalEmail(props) {
  const html = await render(h(TransactionalEmail, props));
  const renderedText = await render(h(TransactionalEmail, props), { plainText: true });
  const text = ['confirmation', 'shipping', 'delivery'].includes(props.kind) ? `${subjects[props.kind]}\n\n${renderedText}` : renderedText;
  return { html, text };
}