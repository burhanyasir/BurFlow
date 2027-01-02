import { DashboardLayout } from '../../../components/dashboard';
import { PageHead } from '../../../components/dash/ui';
import { TeamMembersSection } from '../settings/SettingsPage';

export default function TeamPage() {
  return (
    <DashboardLayout>
      <div className="space-y-4">
        <PageHead title="Team" sub="Who can sign in, and what each person sees." />
        <TeamMembersSection />
      </div>
    </DashboardLayout>
  );
}
