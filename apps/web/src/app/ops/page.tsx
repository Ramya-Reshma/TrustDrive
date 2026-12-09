import { redirect } from 'next/navigation';

/** The back office has no page of its own at /ops; send people to the leads list (the staff home in the header). */
export default function OpsIndexPage() {
  redirect('/ops/cases');
}
