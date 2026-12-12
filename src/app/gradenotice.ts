/**
 * The grades that appeared between two fetches of the continuous assessment (src/gaps/grades.ts), and the notice that
 * announces them (docs/notifications.md). Pure functions: the GAPS sync (src/app/sync.ts) compares the saved
 * snapshot with what it just fetched.
 */
import type { CourseGrades } from "../gaps/grades.js";
import type { Notice } from "./notify.js";

export interface NewGrade {
  course: string;
  title: string;
  grade: string;
  classAverage: string;
}

/** GAPS shows an assessment before it is graded, with an empty cell or a dash. */
const graded = (grade: string) => /\d/.test(grade);

const keyOf = (course: string, type: string, date: string, title: string) => JSON.stringify([course, type, date, title]);

/** The assessments graded in `after` whose grade `before` did not have (new, or corrected since). */
export function newGrades(before: CourseGrades[], after: CourseGrades[]): NewGrade[] {
  const known = new Map<string, string>();
  for (const course of before) for (const part of course.parts) for (const a of part.assessments) known.set(keyOf(course.course, part.type, a.date, a.title), a.grade);
  const found: NewGrade[] = [];
  for (const course of after)
    for (const part of course.parts)
      for (const a of part.assessments) {
        if (!graded(a.grade) || known.get(keyOf(course.course, part.type, a.date, a.title)) === a.grade) continue;
        found.push({ course: course.course, title: a.title, grade: a.grade, classAverage: a.classAverage });
      }
  return found;
}

/** The course code at the start of a GAPS course name ("MAD-E - Mathématiques discrètes" → "MAD"). */
const shortCourse = (name: string) => name.match(/^[A-Z][A-Z0-9]*/)?.[0] ?? name;

export function gradeNotice(grades: NewGrade[]): Notice {
  const line = (g: NewGrade) => `${shortCourse(g.course)} · ${g.title || "évaluation"} : ${g.grade}${graded(g.classAverage) ? ` (classe ${g.classAverage})` : ""}`;
  const courses = [...new Set(grades.map((g) => shortCourse(g.course)))];
  return {
    kind: "grades",
    title: grades.length === 1 ? `Nouvelle note en ${courses[0]}` : `${grades.length} nouvelles notes (${courses.join(", ")})`,
    body: grades.map(line).join("\n"),
    url: "/grades",
    tag: "grades",
  };
}
