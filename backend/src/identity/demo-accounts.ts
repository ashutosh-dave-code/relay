export const demoOrganisation = {
  slug: 'relay-demo',
  name: 'Relay Demo',
  plan: 'starter',
} as const;

// Published test credentials, never enabled on an ordinary deployment.
export const demoAccounts = [
  { role: 'org_admin', email: 'admin@relay.demo', password: 'RelayAdmin@123' },
  { role: 'org_member', email: 'member@relay.demo', password: 'RelayMember@123' },
  { role: 'platform_operator', email: 'operator@relay.demo', password: 'RelayOperator@123' },
] as const;

export const demoEnabled = () => process.env.DEMO_MODE === 'true';
export const organisationCanAuthenticate = (slug: string) =>
  slug !== demoOrganisation.slug || demoEnabled();
export const reservedOrganisationSlugs = [
  demoOrganisation.slug, 'starter-demo', 'growth-demo',
];
