import { storefrontSource } from '../../../lib/server/storefront';
import StorefrontClient from '../../storefront-client';

// This shell contains no customer data. All admin data/actions require verified
// Supabase bearer identity plus PRINT_ADMIN_USER_IDS in the existing adapter.
export default async function PrintAdmin() {
  const { styles, markup } = await storefrontSource(true);
  return <><style dangerouslySetInnerHTML={{ __html: styles }} />
    <div dangerouslySetInnerHTML={{ __html: markup }} /><StorefrontClient admin /></>;
}