// Regression tests for the bug-bash fixes.
// Runs without a database: Mongoose model methods are stubbed per test.
// Usage: npm test
process.env.JWT_SECRET = "test-secret";
process.env.ADMIN_REGISTRATION_KEY = "admin-key";

const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const bcrypt = require("bcrypt");
const jwt = require("jsonwebtoken");
const mongoose = require("mongoose");

// Stub the DB connection so app.js can be loaded without MongoDB
const dbPath = path.join(__dirname, "../src/config/db.js");
require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: async () => true };

const User = require("../src/models/User");
const Course = require("../src/models/Course");
const Enrollment = require("../src/models/Enrollment");
const AssignmentSubmission = require("../src/models/AssignmentSubmission");
const QuizSubmission = require("../src/models/QuizSubmission");
const authService = require("../src/services/auth.service");
const quizService = require("../src/services/quiz.service");
const enrollmentService = require("../src/services/enrollment.service");
const adminService = require("../src/services/admin.service");
const courseService = require("../src/services/course.service");
const assignmentService = require("../src/services/assignment.service");
const app = require("../app");

const restore = [];
const stub = (obj, key, fn) => {
  const orig = obj[key];
  obj[key] = fn;
  restore.push(() => (obj[key] = orig));
};
beforeEach(() => {
  while (restore.length) restore.pop()();
});

const oid = () => new mongoose.Types.ObjectId();
const makeCourse = () =>
  new Course({
    title: "T",
    description: "D",
    instructorName: "I",
    price: 100,
    batches: [{ name: "B1", startDate: new Date() }],
    syllabus: [
      {
        title: "M1",
        lessons: [
          { title: "L1", videoUrl: "v1", quiz: [{ question: "q", options: ["a", "b"], correctIndex: 1 }, { question: "q2", options: ["a", "b"], correctIndex: 0 }] },
          { title: "L2", videoUrl: "v2", assignmentPrompt: "do it", liveClassLink: "https://meet" },
        ],
      },
    ],
  });

// ---------- BE: authentication ----------
test("BUG-B01 login verifies bcrypt hash (correct password succeeds)", async () => {
  const hash = await bcrypt.hash("student123", 10);
  stub(User, "findOne", async () => ({ _id: oid(), name: "S", email: "s@x.com", role: "student", passwordHash: hash }));
  const res = await authService.login({ email: "s@x.com", password: "student123" });
  assert.ok(res.token);
});

test("BUG-B01 login rejects wrong password and raw-hash password", async () => {
  const hash = await bcrypt.hash("student123", 10);
  stub(User, "findOne", async () => ({ _id: oid(), role: "student", passwordHash: hash }));
  await assert.rejects(authService.login({ email: "s@x.com", password: "wrong" }), /Invalid email or password/);
  await assert.rejects(authService.login({ email: "s@x.com", password: hash }), /Invalid email or password/);
});

test("BUG-B02 register ignores role in body (no privilege escalation)", async () => {
  stub(User, "findOne", async () => null);
  let created;
  stub(User, "create", async (doc) => (created = { _id: oid(), ...doc }));
  const res = await authService.register({ name: "Eve", email: "eve@x.com", password: "secret1", role: "admin" });
  assert.equal(created.role, "student");
  assert.equal(res.user.role, "student");
});

test("BUG-B02 register with valid adminKey creates admin, invalid key rejected", async () => {
  stub(User, "findOne", async () => null);
  stub(User, "create", async (doc) => ({ _id: oid(), ...doc }));
  const ok = await authService.register({ name: "Ad", email: "a@x.com", password: "secret1", adminKey: "admin-key" });
  assert.equal(ok.user.role, "admin");
  await assert.rejects(authService.register({ name: "Ad", email: "b@x.com", password: "secret1", adminKey: "nope" }), /Invalid admin registration key/);
});

test("BUG-B13 banned user cannot log in", async () => {
  const hash = await bcrypt.hash("student123", 10);
  stub(User, "findOne", async () => ({ _id: oid(), role: "student", passwordHash: hash, isBanned: true }));
  await assert.rejects(authService.login({ email: "s@x.com", password: "student123" }), /banned/);
});

// ---------- BE: quiz ----------
test("BUG-B04 quiz percent is out of 100", async () => {
  const course = makeCourse();
  const lessonId = course.syllabus[0].lessons[0]._id;
  stub(Enrollment, "findOne", async () => ({ _id: oid() }));
  stub(Course, "findById", async () => course);
  stub(QuizSubmission, "create", async (d) => ({ _id: oid(), ...d }));
  const r = await quizService.submitQuiz(oid(), { courseId: course._id, lessonId, answers: [1, 1] });
  assert.equal(r.score, 1);
  assert.equal(r.percent, 50);
  const full = await quizService.submitQuiz(oid(), { courseId: course._id, lessonId, answers: [1, 0] });
  assert.equal(full.percent, 100);
});

// ---------- BE: enrollment ----------
test("BUG-B05 new student can enroll; duplicate enrollment rejected", async () => {
  const course = makeCourse();
  stub(Course, "findById", async () => course);
  stub(Enrollment, "findOne", async () => null);
  stub(Enrollment, "create", async (d) => ({ _id: oid(), ...d }));
  const e = await enrollmentService.enrollCourse(oid(), course._id, course.batches[0]._id);
  assert.ok(e._id);
  stub(Enrollment, "findOne", async () => ({ _id: oid() }));
  await assert.rejects(enrollmentService.enrollCourse(oid(), course._id), /Already enrolled/);
});

test("BUG-B05 enroll rejects batch from another course and invalid ids", async () => {
  const course = makeCourse();
  stub(Course, "findById", async () => course);
  stub(Enrollment, "findOne", async () => null);
  await assert.rejects(enrollmentService.enrollCourse(oid(), course._id, oid()), /Invalid batch/);
  await assert.rejects(enrollmentService.enrollCourse(oid(), "abc"), /Course not found/);
});

test("BUG-B06 completeLesson awaits save and computes percent", async () => {
  const course = makeCourse();
  const studentId = oid();
  let saved = false;
  const enrollment = {
    student: studentId,
    course: course._id,
    progress: { completedLessons: [], percent: 0 },
    save: () => new Promise((r) => setTimeout(() => { saved = true; r(); }, 20)),
  };
  stub(Enrollment, "findById", async () => enrollment);
  stub(Course, "findById", async () => course);
  const res = await enrollmentService.completeLesson(studentId, oid(), course.syllabus[0].lessons[0]._id);
  assert.equal(saved, true, "save() must be awaited before responding");
  assert.equal(res.progress.percent, 50);
});

test("BUG-B07 student cannot complete lessons on someone else's enrollment / foreign lesson", async () => {
  const course = makeCourse();
  const enrollment = { student: oid(), course: course._id, progress: { completedLessons: [], percent: 0 }, save: async () => {} };
  stub(Enrollment, "findById", async () => enrollment);
  stub(Course, "findById", async () => course);
  await assert.rejects(enrollmentService.completeLesson(oid(), oid(), course.syllabus[0].lessons[0]._id), /not allowed/);
  await assert.rejects(enrollmentService.completeLesson(enrollment.student, oid(), oid()), /Lesson not found/);
});

// ---------- BE: admin ----------
test("BUG-B08 admin assignment filter uses 'course' field", async () => {
  let usedFilter;
  const chain = { populate() { return chain; }, sort: async () => [] };
  stub(AssignmentSubmission, "find", (f) => { usedFilter = f; return chain; });
  const cid = oid().toString();
  await adminService.getAssignments({ courseId: cid });
  assert.deepEqual(usedFilter, { course: cid });
});

test("BUG-B11 deleting a course removes its enrollments and submissions", async () => {
  const id = oid().toString();
  const deleted = [];
  stub(Course, "findByIdAndDelete", async () => ({ _id: id }));
  stub(Enrollment, "deleteMany", async (f) => deleted.push(["enr", f]));
  stub(AssignmentSubmission, "deleteMany", async (f) => deleted.push(["asg", f]));
  stub(QuizSubmission, "deleteMany", async (f) => deleted.push(["quiz", f]));
  await adminService.deleteCourse(id);
  assert.equal(deleted.length, 3);
});

test("BUG-B12 negative course price rejected by schema", async () => {
  const c = new Course({ title: "t", description: "d", instructorName: "i", price: -5 });
  const err = c.validateSync();
  assert.ok(err?.errors?.price);
});

// ---------- BE: courses ----------
test("BUG-B09 search with regex special characters does not throw", async () => {
  let usedFilter;
  const chain = { sort() { return chain; }, skip() { return chain; }, limit: async () => [] };
  stub(Course, "find", (f) => { usedFilter = f; return chain; });
  stub(Course, "countDocuments", async () => 0);
  await courseService.getCourses({ search: "C++ (" });
  const re = new RegExp(usedFilter.$or[0].title.$regex, "i");
  assert.ok(re.test("Learn C++ ("));
});

test("BUG-B10 public course response hides paid content", async () => {
  const course = makeCourse();
  stub(Course, "findById", async () => course);
  const pub = await courseService.getCourseById(course._id.toString());
  const lesson = pub.syllabus[0].lessons[0];
  assert.equal(lesson.videoUrl, undefined);
  assert.equal(lesson.quiz, undefined);
  assert.equal(lesson.hasQuiz, true);
  const full = await courseService.getCourseById(course._id.toString(), { fullAccess: true });
  assert.equal(full.syllabus[0].lessons[0].videoUrl, "v1");
  await assert.rejects(courseService.getCourseById("not-an-id"), /Course not found/);
});

test("BUG-B14 assignment submission validates input", async () => {
  await assert.rejects(assignmentService.submitAssignment(oid(), { courseId: oid(), lessonId: oid(), answerType: "text", answer: "   " }), /cannot be empty/);
  await assert.rejects(assignmentService.submitAssignment(oid(), { courseId: oid(), lessonId: oid(), answerType: "link", answer: "not a link" }), /valid http/);
});

// ---------- HTTP level ----------
const withServer = async (fn) => {
  const server = app.listen(0);
  const base = `http://127.0.0.1:${server.address().port}`;
  try { await fn(base); } finally { server.close(); }
};

test("BUG-B03 invalid/forged token gets 401 (not passed through)", async () => {
  await withServer(async (base) => {
    const r = await fetch(`${base}/api/enrollments/my`, { headers: { Authorization: "Bearer forged.token.value" } });
    assert.equal(r.status, 401);
    const noAuth = await fetch(`${base}/api/enrollments/my`);
    assert.equal(noAuth.status, 401);
  });
});

test("BUG-B03 valid token still works", async () => {
  stub(Enrollment, "find", () => ({ populate() { return this; }, sort: async () => [] }));
  await withServer(async (base) => {
    const token = jwt.sign({ id: oid().toString(), role: "student" }, process.env.JWT_SECRET);
    const r = await fetch(`${base}/api/enrollments/my`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(r.status, 200);
  });
});

test("BUG-B15 CORS allows PATCH and DELETE (preflight + response headers)", async () => {
  await withServer(async (base) => {
    for (const method of ["PATCH", "DELETE"]) {
      const r = await fetch(`${base}/api/admin/courses/x`, {
        method: "OPTIONS",
        headers: { Origin: "http://localhost:5173", "Access-Control-Request-Method": method, "Access-Control-Request-Headers": "authorization,content-type" },
      });
      assert.ok(r.status === 204 || r.status === 200);
      assert.match(r.headers.get("access-control-allow-methods"), new RegExp(method));
    }
    // non-preflight responses must not advertise a narrower method list
    const r2 = await fetch(`${base}/`, { headers: { Origin: "http://localhost:5173" } });
    const allow = r2.headers.get("access-control-allow-methods");
    assert.ok(allow === null || /PATCH/.test(allow));
  });
});

test("BUG-B16 register validation returns readable errors", async () => {
  await withServer(async (base) => {
    const r = await fetch(`${base}/api/auth/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "A", email: "bad", password: "1" }) });
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.ok(Array.isArray(body.errors) && body.errors.length >= 3);
  });
});

test("BUG-B10 admin still receives full syllabus in course list (VideoClasses/ManageCourses)", async () => {
  const course = makeCourse();
  const chain = { sort() { return chain; }, skip() { return chain; }, limit: async () => [course] };
  stub(Course, "find", () => chain);
  stub(Course, "countDocuments", async () => 1);
  const pub = await courseService.getCourses({});
  assert.equal(pub.courses[0].syllabus[0].lessons[1].liveClassLink, undefined);
  const adm = await courseService.getCourses({}, { fullAccess: true });
  assert.equal(adm.courses[0].syllabus[0].lessons[1].liveClassLink, "https://meet");
});
