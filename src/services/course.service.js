// service to handle course-related operations

const mongoose = require("mongoose");
const Course = require("../models/Course");

// escape user input before using it inside a RegExp
const escapeRegex = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Hide paid lesson content (video links, live links, assignment prompts,
// quiz questions/answers) from users who are not enrolled.
const toPublicCourse = (course) => {
  const obj = typeof course.toObject === "function" ? course.toObject() : course;
  return {
    ...obj,
    syllabus: (obj.syllabus || []).map((mod) => ({
      _id: mod._id,
      title: mod.title,
      lessons: (mod.lessons || []).map((lesson) => ({
        _id: lesson._id,
        title: lesson.title,
        hasQuiz: Array.isArray(lesson.quiz) && lesson.quiz.length > 0,
        hasAssignment: !!lesson.assignmentPrompt,
        hasLiveClass: !!lesson.liveClassLink,
      })),
    })),
  };
};

const getCourses = async (query, { fullAccess = false } = {}) => {
  const {
    page = 1,
    limit = 8,
    search = "",
    sort = "",
    category,
    tags,
  } = query;

  // Validate and sanitize pagination parameters
  const pageNum = Math.max(1, parseInt(page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(limit, 10) || 8)); // Max 100 items per page

  const filter = {};

  if (search && typeof search === "string" && search.trim()) {
    const safe = escapeRegex(search.trim());
    filter.$or = [
      { title: { $regex: safe, $options: "i" } },
      { instructorName: { $regex: safe, $options: "i" } },
    ];
  }

  if (category && typeof category === "string") {
    filter.category = category;
  }

  if (tags && typeof tags === "string") {
    const tagArray = tags.split(",").map(t => t.trim()).filter(t => t); // "mern,react"
    if (tagArray.length > 0) {
      filter.tags = { $in: tagArray };
    }
  }

  let sortObj = {};
  if (sort === "price_asc") sortObj.price = 1;
  if (sort === "price_desc") sortObj.price = -1;

  const skip = (pageNum - 1) * limitNum;

  const [courses, total] = await Promise.all([
    Course.find(filter)
      .sort(sortObj)
      .skip(skip)
      .limit(limitNum),
    Course.countDocuments(filter),
  ]);

  return {
    courses: fullAccess ? courses : courses.map(toPublicCourse),
    total,
    page: pageNum,
    totalPages: Math.ceil(total / limitNum),
  };
};

const getCourseById = async (id, { fullAccess = false } = {}) => {
  if (!mongoose.isValidObjectId(id)) throw new Error("Course not found");
  const course = await Course.findById(id);
  if (!course) throw new Error("Course not found");
  return fullAccess ? course : toPublicCourse(course);
};

module.exports = { getCourses, getCourseById, toPublicCourse };
