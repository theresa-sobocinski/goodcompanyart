import React from 'react';
import { Html, Head, Preview, Body, Container, Section, Row, Column, Text, Heading, Img, Hr, Button, Link } from '@react-email/components';
import { trackingUrl } from '../supplier-lifecycle.mjs';

const h = React.createElement;
const text = { fontSize: '15px', lineHeight: '24px', color: '#444444', margin: '0 0 12px' };
const muted = { ...text, color: '#666666', margin: '0' };
const heading = { color: '#171717', fontSize: '22px', lineHeight: '30px', fontWeight: 'bold', margin: '0 0 16px' };
const divider = { borderColor: '#e5e5e5', margin: '28px 0' };
const frames = { oak: 'Natural oak', black: 'Black oak', white: 'White oak', dark: 'Dark oak', 'metal-black': 'Black metal', 'metal-white': 'White metal', 'metal-silver': 'Silver metal', 'metal-gold': 'Gold metal' };

function ShippingProgress({ delivered = false }) {
  const circle = { width: '28px', height: '28px', borderRadius: '50%', border: '2px solid #171717', backgroundColor: '#171717', color: '#ffffff', textAlign: 'center', fontSize: '18px', lineHeight: '28px', margin: '0' };
  const line = color => h(Column, { style: { verticalAlign: 'middle' } }, h(Hr, { style: { border: 'none', borderTop: `4px solid ${color}`, margin: '0' } }));
  // Separate full-width table rows keep every label inside the panel. No
  // negative positioning, overflow clipping or fixed-width progress graphic.
  return h(Section, { 'aria-label': delivered ? 'Confirmed complete. Shipped complete. Delivered complete.' : 'Confirmed complete. Shipped current. Delivered pending.', style: { margin: '20px 0' } },
    h(Row, null,
      h(Column, { width: '32', style: { width: '32px' } }, h(Text, { style: circle }, '✓')),
      line('#171717'),
      h(Column, { width: '32', style: { width: '32px' } }, h(Text, { style: circle }, delivered ? '✓' : '●')),
      line(delivered ? '#171717' : '#cccccc'),
      h(Column, { width: '32', style: { width: '32px' } }, h(Text, { style: delivered ? circle : { ...circle, backgroundColor: '#f5f5f3', borderColor: '#bbbbbb', color: '#666666' } }, delivered ? '✓' : ''))),
    h(Row, { style: { tableLayout: 'fixed', width: '100%', marginTop: '8px' } },
      ...['Confirmed', 'Shipped', 'Delivered'].map((label, index) => h(Column, { key: label, width: '33.33%', style: { width: '33.33%', verticalAlign: 'top' } },
        h(Text, { style: { ...muted, fontSize: '13px', lineHeight: '20px', fontWeight: index === (delivered ? 2 : 1) ? 'bold' : 'normal', color: index === 2 && !delivered ? '#777777' : '#171717', textAlign: index === 0 ? 'left' : index === 1 ? 'center' : 'right' } }, label)))));
}

export function ShippingLayout({ data, supportEmail, subject, delivered = false }) {
  const address = data.shippingAddress?.address ? { ...data.shippingAddress.address, name: data.shippingAddress.name } : data.shippingAddress || {};
  const firstName = (data.customerName || address.name || '').trim().split(/\s+/)[0];
  const country = (address.country || address.countryCode) === 'US' ? 'United States' : address.country || address.countryCode;
  const locality = [address.city, [address.state, address.zipcode || address.postalCode || address.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ');
  const addressLines = [address.name, address.street1 || address.line1, address.street2 || address.line2, locality, country].filter(Boolean);
  const shipments = data.shipments?.length ? data.shipments : [{}];
  const framed = data.items?.every(item => item.frame && item.frame !== 'unframed' && !item.digitalOnly);
  const eventAt = delivered ? data.deliveredAt : data.shippedAt;
  const eventDate = eventAt && Number.isFinite(Date.parse(eventAt)) ? new Date(eventAt).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' }) : null;
  return h(Html, { lang: 'en' }, h(Head), h(Preview, null, subject),
    h(Body, { style: { backgroundColor: '#ffffff', fontFamily: 'Arial, Helvetica, sans-serif', color: '#171717', margin: '0', padding: '0' } },
      h(Container, { style: { width: '100%', maxWidth: '600px', margin: '0 auto' } },
        h(Section, { style: { padding: '36px 24px' } },
          h(Text, { style: { fontFamily: 'Georgia, Times New Roman, serif', fontSize: '30px', letterSpacing: '-0.8px', margin: '0 0 32px' } }, 'The Companion Piece'),
          h(Heading, { as: 'h1', style: heading }, delivered ? 'Your order has arrived.' : 'Your order is on the way.'),
          h(Text, { style: text }, delivered
            ? `It's home${firstName ? `, ${firstName}` : ''}. We hope your new piece brings a little more joy to your everyday and finds a special place on your wall.`
            : `Good news${firstName ? `, ${firstName}` : ''}. Your artwork is ${framed ? 'framed, ' : ''}packed and headed to its new home. We can't wait for you to see it in person.`),
          h(Row, { style: { marginBottom: '24px' } },
            h(Column, null, h(Text, { style: { ...text, color: '#171717', margin: '0' } }, `Order #${String(data.orderNumber).replace(/^#/, '')}`)),
            eventDate ? h(Column, { align: 'right' }, h(Text, { style: { ...muted, textAlign: 'right', fontSize: '13px' } }, eventDate)) : null),
          ...shipments.map((shipment, index) => {
            const url = trackingUrl(shipment.trackingUrl);
            return h(Section, { key: index, style: { backgroundColor: '#f5f5f3', padding: '18px', marginTop: index ? '16px' : '0' } },
              delivered ? h(Section, null,
                h(Text, { style: { ...muted, fontSize: '13px' } }, 'Delivered'),
                eventDate ? h(Text, { style: { ...text, color: '#171717', fontSize: '20px', fontWeight: 'bold', margin: '8px 0 0' } }, eventDate) : null) : shipment.estimatedArrival ? h(Section, null,
                h(Text, { style: { ...muted, fontSize: '13px' } }, 'Estimated delivery'),
                h(Text, { style: { ...text, color: '#171717', fontSize: '20px', fontWeight: 'bold', margin: '8px 0 0' } }, shipment.estimatedArrival)) : null,
              h(ShippingProgress, { delivered }),
              url ? h(Button, { href: url, style: { display: 'block', boxSizing: 'border-box', width: '100%', textAlign: 'center', backgroundColor: '#171717', color: '#ffffff', padding: '16px 0', fontSize: '16px', textDecoration: 'none' } }, delivered ? 'View delivery details' : 'Track your order') : null,
              shipment.carrier ? h(Text, { style: { ...muted, textAlign: 'center', fontSize: '12px', marginTop: '12px' } }, `${delivered ? 'Delivered by' : 'Shipped via'} ${shipment.carrier}`) : null,
              shipment.trackingNumber ? h(Text, { style: { ...muted, textAlign: 'center', fontSize: '12px', overflowWrap: 'anywhere', wordBreak: 'break-all' } }, `Tracking number: ${shipment.trackingNumber}`) : null);
          }),
          !delivered && data.shipments?.some(shipment => trackingUrl(shipment.trackingUrl)) ? h(Text, { style: { ...muted, fontSize: '12px', marginTop: '12px' } }, 'Tracking updates may take a little time to appear after shipping.') : null,
          h(Hr, { style: divider }),
          h(Heading, { as: 'h2', style: { ...heading, fontSize: '17px' } }, delivered ? "What's arrived" : "What's on the way"),
          ...(data.items || []).map((item, index) => h(Section, { key: index, style: { paddingBottom: '16px' } },
            h(Row, null,
              item.thumbnailUrl ? h(Column, { width: '98', style: { width: '98px', paddingRight: '16px', verticalAlign: 'top' } },
                h(Img, { src: item.thumbnailUrl, alt: item.designName || 'Personalized artwork', width: '82', style: { width: '82px', maxWidth: '100%', height: 'auto', display: 'block' } })) : null,
              h(Column, { style: { verticalAlign: 'top' } },
                h(Text, { style: { ...text, color: '#171717', fontWeight: 'bold', margin: '0 0 4px' } }, item.designName || 'Personalized artwork'),
                h(Text, { style: muted }, [item.size ? `${item.size} in` : null, frames[item.frame] || item.frameFinish || item.frame].filter(Boolean).join(' · ')),
                h(Text, { style: muted }, `Quantity: ${item.quantity}`),
                item.frame && item.frame !== 'unframed' ? h(Text, { style: muted }, 'Framed & ready to hang') : null)))),
          addressLines.length ? h(Section, null, h(Hr, { style: divider }),
            h(Heading, { as: 'h2', style: { ...heading, fontSize: '17px' } }, delivered ? 'Delivered to' : 'Shipping to'),
            ...addressLines.map((line, index) => h(Text, { key: index, style: muted }, line))) : null,
          h(Hr, { style: divider }),
          h(Section, { style: { textAlign: 'center', paddingTop: '8px' } },
            h(Text, { style: { ...text, color: '#171717', fontWeight: 'bold', fontSize: '17px' } }, delivered ? 'Something not quite right?' : 'Need a hand?'),
            delivered ? h(Text, { style: { ...muted, marginBottom: '8px' } }, "If your order hasn't arrived or needs a little attention, we're here to help. Reply to this email and we'll be happy to help.") : null,
            h(Text, { style: muted }, h(Link, { href: `mailto:${supportEmail}`, style: { color: '#666666', textDecoration: 'underline' } }, supportEmail)),
            h(Text, { style: muted }, h(Link, { href: 'https://thecompanionpiece.com', style: { color: '#666666', textDecoration: 'none' } }, 'thecompanionpiece.com')))))));
}