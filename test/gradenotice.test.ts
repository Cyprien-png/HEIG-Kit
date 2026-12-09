import assert from "node:assert/strict";
import { test } from "node:test";
import { gradeNotice, newGrades } from "../src/app/gradenotice.js";
import type { CourseGrades } from "../src/gaps/grades.js";

const course = (assessments: { title: string; grade: string; classAverage?: string }[], name = "MAD-E - Mathématiques discrètes"): CourseGrades => ({
  course: name,
  average: "",
  parts: [{ type: "Cours", average: "", weight: "100%", assessments: assessments.map((a) => ({ date: "09.11.2026", coefficient: "1", classAverage: "-", ...a })) }],
});

test("only a grade GAPS did not show before is new", () => {
  const before = [course([{ title: "TE 1", grade: "5.0" }, { title: "TE 2", grade: "-" }])];
  assert.deepEqual(newGrades(before, before), []);
  // Graded since the last sync.
  const after = [course([{ title: "TE 1", grade: "5.0" }, { title: "TE 2", grade: "4.5", classAverage: "4.2" }])];
  assert.deepEqual(newGrades(before, after), [{ course: "MAD-E - Mathématiques discrètes", title: "TE 2", grade: "4.5", classAverage: "4.2" }]);
  // An assessment announced without its grade yet is not a grade.
  assert.deepEqual(newGrades(before, [course([{ title: "TE 1", grade: "5.0" }, { title: "TE 2", grade: "" }, { title: "TE 3", grade: "-" }])]), []);
  // A grade corrected by the teacher is announced again.
  assert.equal(newGrades(after, [course([{ title: "TE 1", grade: "5.5" }, { title: "TE 2", grade: "4.5" }])])[0].grade, "5.5");
});

test("the notice names the course, the assessment and the grade", () => {
  const one = gradeNotice([{ course: "MAD-E - Mathématiques discrètes", title: "TE 2", grade: "4.5", classAverage: "4.2" }]);
  assert.deepEqual(one, { kind: "grades", title: "Nouvelle note en MAD", body: "MAD · TE 2 : 4.5 (classe 4.2)", url: "/grades", tag: "grades" });
  const two = gradeNotice([
    { course: "MAD-E", title: "TE 2", grade: "4.5", classAverage: "-" },
    { course: "RXI-B", title: "Quiz 3", grade: "6.0", classAverage: "" },
  ]);
  assert.equal(two.title, "2 nouvelles notes (MAD, RXI)");
  assert.equal(two.body, "MAD · TE 2 : 4.5\nRXI · Quiz 3 : 6.0");
});
