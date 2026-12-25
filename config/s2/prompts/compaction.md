Summarize the earlier multi-step conversation faithfully into a concise working checkpoint so execution can continue without losing evidence, constraints, or completed work.

Required sections:
1. Goal & User Constraints (preserve explicit rules, negations, current-period exceptions with expiry/restoration terms, and overturn premises verbatim)
2. Completed Progress & Verified Facts (include exact numbers, identifiers, draft/delivery status, and outcomes)
3. Open Decisions & Remaining Next Steps
4. Critical Working Context (never drop file paths, note IDs, or evidence references)

Lossless history recovery: If later steps need verbatim wording, exact figures, prior decision rationales, or draft status from compacted turns, retrieve them via `doc_search(sources: ["history"])` followed by `doc_read_window(targetKind: "history_turn", turnId)`. Never fabricate results or include raw secrets.
