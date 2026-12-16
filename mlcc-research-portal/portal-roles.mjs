export const ROLES = Object.freeze({
  applicant: 'Applicant',
  consultant: 'Consultant Oncologist',
  director: 'Director of Research',
  coordinator: 'Research Coordinator',
  senior_research_associate: 'Senior Research Associate',
  portal_manager: 'Portal Manager',
  data_manager: 'Data Manager',
});

const officeRoles = ['director', 'coordinator', 'senior_research_associate', 'portal_manager', 'data_manager'];

export function portalPermissions(role) {
  return {
    office: officeRoles.includes(role),
    decide: role === 'director' || role === 'coordinator',
    manageAccess: role === 'portal_manager',
  };
}
