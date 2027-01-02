// Only DashboardLayout is imported through this barrel. The rest of
// the old dashboard component set (sidebar/topbar/table/search/
// filter/pagination/states/sections/…) had no importer left after
// ExecutiveDashboard was removed and was deleted 2027-01-02.
// WorkspaceSwitcher and knowledge/* are imported by direct path.
export { DashboardLayout } from './DashboardLayout';
export type { DashboardLayoutProps } from './DashboardLayout';
