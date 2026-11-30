// Only provenance can be repaired automatically. Facts, certainty, state values
// and the original source remain unchanged and must pass the normal validator.
export function proposeEvidenceRepairs(payload: {
    raw_text: string;
    changes?: {
        facts: string[];
        evidence: string;
        state_changes?: {
            subject: string;
            field: string;
            to: string;
            evidence: string;
        }[];
    }[];
}) {
    const patches: {
        path: string;
        value: string;
    }[] = [];
    const source = payload.raw_text;
    for (const [index, change] of (payload.changes ?? []).entries()) {
        let evidence = change.evidence;
        if ((!evidence.trim() || !source.includes(evidence)) && change.facts.length) {
            const positions = change.facts.map(fact => ({ fact, start: source.indexOf(fact) }));
            if (positions.every(({ fact, start }) => fact.trim().length >= 2 && start >= 0 && source.indexOf(fact, start + 1) < 0)) {
                const start = Math.min(...positions.map(item => item.start));
                const end = Math.max(...positions.map(item => item.start + item.fact.length));
                if (end - start <= 4000) {
                    evidence = source.slice(start, end);
                    patches.push({ path: `changes[${index}].evidence`, value: evidence });
                }
            }
        }
        for (const [stateIndex, state] of (change.state_changes ?? []).entries()) {
            if ((!state.evidence.trim() || !source.includes(state.evidence)) && source.includes(evidence) && [state.subject, state.field, state.to].every(text => text.length >= 2 && evidence.includes(text))) {
                patches.push({ path: `changes[${index}].state_changes[${stateIndex}].evidence`, value: evidence });
            }
        }
    }
    return patches.slice(0, 60);
}
