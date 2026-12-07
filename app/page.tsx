import { storefrontSource } from '../lib/server/storefront';
import StorefrontClient from './storefront-client';

export default async function Storefront() {
  const { styles, markup } = await storefrontSource();
  return <><style dangerouslySetInnerHTML={{ __html: styles }} />
    <link rel="stylesheet" href="/gallery.css" />
    <div dangerouslySetInnerHTML={{ __html: markup }} /><StorefrontClient /></>;
}