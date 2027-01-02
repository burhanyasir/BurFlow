import { Link } from 'react-router-dom';
import { DashboardLayout } from '../../../components/dashboard';
import { PageHead, Panel } from '../../../components/dash/ui';

const LINKS = [
  { to: '/contact', label: 'Contact us', body: 'Send the BurFlow team a message.' },
  { to: '/docs', label: 'Help guides', body: 'Setup, widget and knowledge guides.' },
  { to: '/dashboard/billing', label: 'Billing', body: 'Your plan, usage and payment.' },
  { to: '/dashboard/widget', label: 'Chat on your website', body: 'Check the widget is live and answering.' },
];
export default function SupportPage() {
  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead title="Support" sub="Get help without hunting through settings." />
        <div className="grid gap-3 sm:grid-cols-2">
          {LINKS.map(l => (
            <Panel key={l.to}>
              <Link to={l.to} className="flex min-h-11 flex-col justify-center">
                <span className="font-semibold text-foreground">{l.label}</span>
                <span className="mt-0.5 text-sm text-muted-foreground">{l.body}</span>
              </Link>
            </Panel>
          ))}
        </div>
      </div>
    </DashboardLayout>
  );
}
