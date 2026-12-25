# Second pass on P0 findings (lead reviewer)

Confirmed by reading the source and by a failing test: B2-028, B3-001, B3-002, B3-007, B3-008, B3-009, B4-025, B4-026, B5-001, B5-003, B5-006.
Confirmed by reading the source: B2-001/B4-001 (Stamp.find has no hospitalId), B4-029/X-010, F6-001.
Duplicates to merge: B1-018 with B2-001/B4-001 (same cause, different links); B1-024 with B5-001; B1-009 with B5-005; B1-002 with B5-002; B3-015 with F6-002.
Still to recheck: all other P0s, then P1s. B3 tests: 63 run, 9 pass, 54 fail; B3-031 and B3-033 setup was doubted by their author. summary-B3.md was never written.
B3-004: the document-edit test passes; the four duration tests fail. Narrow the finding to the discharge review path.

## 2026-12-19
Confirmed by running audit/tests/X-p0-recheck.test.js: B1-003, B1-012, B1-018, B1-019, B1-025.
Reproduced by rerunning the reviewers' tests: B4-001/002/003/005, F2-002, F2-005, F2-009, F2-019; server half of F2-001 and F2-011.
Confirmed by reading the source: F2-001, F2-003, F2-008, F2-011, F2-012, F2-013, F5-002.
F2-008 condition: the save wipes data only when the admissions request fails and the fallback lookup of the stay also finds nothing.
Downgraded: F1-001 P0 to P2 (no cross-patient path found).
Merge: B1-003 with F2-009.
Not rechecked by the lead yet: B3-003, B3-004, B3-006, B3-011, B3-012, B3-013, B3-015/F6-002, F5-009, B5-007 (compared 2026-12-15).

Later on 2026-12-19, confirmed in source: F5-009, F3-001; B3-003, B3-004 (discharge review path), B3-006, B3-011, B3-012, B3-013, B3-015/F6-002 also fail their tests.
F3-002 stays potential: needs the visit list and the direct visit lookup to fail together, then a save that succeeds.
Performance run overlapped briefly with light file reads and possibly the end of the F3 review; treat timings as approximate.
