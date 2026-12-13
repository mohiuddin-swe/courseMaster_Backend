const mongoose = require("mongoose");
const Enrollment = require("../models/Enrollment");
const Course = require("../models/Course");

const enrollCourse = async (studentId, courseId, batchId = null) => {
  if (!mongoose.isValidObjectId(courseId)) throw new Error("Course not found");
  if (batchId && !mongoose.isValidObjectId(batchId)) throw new Error("Invalid batch for this course");

  const course = await Course.findById(courseId);
  if (!course) throw new Error("Course not found");

  // Check if already enrolled
  let enrollment = await Enrollment.findOne({
    student: studentId,
    course: courseId,
  });

  if (enrollment) {
    throw new Error("Already enrolled in this course");
  }

  // Only accept a batchId that belongs to this course
  if (batchId && !course.batches.id(batchId)) {
    throw new Error("Invalid batch for this course");
  }

  // Create new enrollment
  enrollment = await Enrollment.create({
    student: studentId,
    course: courseId,
    batchId,
    progress: { completedLessons: [], percent: 0 },
  });

  return enrollment;
};

const getMyEnrollments = async (studentId) => {
  return Enrollment.find({ student: studentId })
    .populate("course", "title instructorName price category tags")
    .sort({ createdAt: -1 });
};

const completeLesson = async (studentId, enrollId, lessonId) => {
  if (!lessonId) throw new Error("lessonId is required");

  const enrollment = await Enrollment.findById(enrollId);
  if (!enrollment) throw new Error("Enrollment not found");

  // A student may only update their own enrollment
  if (String(enrollment.student) !== String(studentId)) {
    throw new Error("You are not allowed to update this enrollment");
  }

  const course = await Course.findById(enrollment.course);
  if (!course) throw new Error("Course not found");

  // lesson must belong to this course
  const lessonExists = course.syllabus.some((mod) => mod.lessons.id(lessonId));
  if (!lessonExists) throw new Error("Lesson not found in this course");

  // avoid duplicates
  const alreadyDone = enrollment.progress.completedLessons
    .map(String)
    .includes(String(lessonId));

  if (!alreadyDone) {
    enrollment.progress.completedLessons.push(lessonId);
  }

  // calculate percent
  const totalLessons = course.syllabus.reduce(
    (sum, mod) => sum + mod.lessons.length,
    0
  );

  const completed = enrollment.progress.completedLessons.length;
  enrollment.progress.percent =
    totalLessons === 0 ? 0 : Math.min(100, Math.round((completed / totalLessons) * 100));

  await enrollment.save();
  return enrollment;
};

module.exports = { enrollCourse, getMyEnrollments, completeLesson };
