import { redirect } from 'next/navigation';

// Print approval now lives inside each order on the Orders page.
export default function PrintAdmin() {
  redirect('/admin/orders');
}
