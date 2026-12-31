import Link from 'next/link';
import { exampleRegisterSessions } from './example-register';

export function DraftHistory({
  sessionId,
  version,
  requirementKey,
}: {
  sessionId?: string | string[] | undefined;
  version?: string | string[] | undefined;
  requirementKey?: string | string[] | undefined;
}) {
  const session = exampleRegisterSessions.find(
    (item) => item.id === (sessionId === undefined ? 'history' : sessionId),
  );
  const selected = session?.drafts.find(
    (draft) => draft.version === (version === undefined ? session.current : version),
  );
  const isApproved = (draft: (typeof exampleRegisterSessions)[number]['drafts'][number]) =>
    session?.approved?.version === draft.version && session.approved.binding === draft.binding;

  return (
    <>
      <nav aria-label="Example planning sessions">
        <ul>
          {exampleRegisterSessions.map((item) => (
            <li key={item.id}>
              <Link
                href={`/dashboard-preview/planning?session=${item.id}`}
                aria-current={session?.id === item.id ? 'page' : undefined}
              >
                {item.name}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {!session ? (
        <p>Requested example session is unavailable. Select an example session.</p>
      ) : (
        <>
          <h2>{session.name}</h2>
          <p>Audience: example team · Write access: not checked · Receipt: none</p>
          <p>
            Current draft: version {session.current} (
            {isApproved(session.drafts.find((draft) => draft.version === session.current)!)
              ? 'approved'
              : 'not approved'}
            )
          </p>
          <p>
            {session.approved
              ? `Approved draft: version ${session.approved.version} · Content binding: ${session.approved.binding}`
              : 'No draft has been approved'}
          </p>
          <nav aria-label="Retained draft versions">
            <ul>
              {session.drafts.map((draft) => (
                <li key={draft.version}>
                  <Link
                    href={`/dashboard-preview/planning?session=${session.id}&version=${draft.version}`}
                    aria-current={selected?.version === draft.version ? 'page' : undefined}
                  >
                    Version {draft.version}
                    {draft.version === session.current ? ' (current)' : ''}
                    {isApproved(draft) ? ' (approved)' : ''}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
          {!selected ? (
            <p>Requested draft version is unavailable. Select a retained version.</p>
          ) : (
            <article>
              <h2>Selected draft: version {selected.version}</h2>
              <p>
                {isApproved(selected)
                  ? 'Selected version is approved'
                  : 'Selected version is not approved'}{' '}
                · Content binding: {selected.binding}
              </p>
              <h3>Summary</h3>
              <p>{selected.summary}</p>
              <h3>Requirements register</h3>
              <table>
                <thead>
                  <tr>
                    <th scope="col">Key</th>
                    <th scope="col">Requirement</th>
                    <th scope="col">Source</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.requirements.map((requirement) => (
                    <tr key={requirement.key} id={requirement.key}>
                      <td>{requirement.key}</td>
                      <td>{requirement.text}</td>
                      <td>{requirement.source}</td>
                      <td>{requirement.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              {requirementKey !== undefined &&
                (Array.isArray(requirementKey) ||
                !selected.requirements.some((item) => item.key === requirementKey) ? (
                  <p>Requested requirement is unavailable in this draft.</p>
                ) : null)}
              <h3>Assumptions</h3>
              <p>{selected.assumptions}</p>
              <h3>Open questions</h3>
              <p>{selected.openQuestions}</p>
              <h3>Verifier result</h3>
              {selected.verifier ? (
                <p>
                  {selected.verifier.result} · {selected.verifier.details}
                </p>
              ) : (
                <p>No verifier result recorded for this draft</p>
              )}
            </article>
          )}
        </>
      )}
    </>
  );
}
