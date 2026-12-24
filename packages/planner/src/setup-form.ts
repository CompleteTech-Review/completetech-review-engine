// Keep this bundled copy byte-for-byte equal to docs/examples/scope-a-project.issue-form.yml.
// It must also work when only the built package is installed.
const form = `name: Scope a project
description: Describe what to build, who will use it, and what is already decided.
body:
  - type: textarea
    id: what-to-build
    attributes:
      label: What should we build?
      description: Describe the problem and what a successful outcome would look like.
      placeholder: 'Example: Build a shared calendar for the community garden so volunteers can see open watering shifts.'
    validations:
      required: true
  - type: textarea
    id: intended-users
    attributes:
      label: Who will use it?
      description: List the people who will use it and what they need to do.
      placeholder: 'Example: Garden volunteers pick shifts, and the coordinator checks which days still need coverage.'
    validations:
      required: true
  - type: textarea
    id: existing-decisions
    attributes:
      label: What is already decided?
      description: List confirmed decisions and constraints. If there are none yet, say so.
      placeholder: 'Example: The first version will show weekly shifts. Reminders are out of scope.'
    validations:
      required: true
`;

export function issueFormPatch(): string {
  const path = '.github/ISSUE_TEMPLATE/scope-a-project.yml';
  const lines = form.slice(0, -1).split('\n');
  return (
    `diff --git a/${path} b/${path}\n` +
    'new file mode 100644\n' +
    '--- /dev/null\n' +
    `+++ b/${path}\n` +
    `@@ -0,0 +1,${lines.length} @@\n` +
    lines.map((line) => `+${line}\n`).join('')
  );
}
