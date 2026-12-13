// controller for course-related routes

const jwt = require("jsonwebtoken");
const courseService = require("../services/course.service");
const Enrollment = require("../models/Enrollment");
const connectDB = require("../config/db");

// Decode the token if one is sent; public routes must still work without it.
const getOptionalUser = (req) => {
  const header = req.headers.authorization;
  if (!header) return null;
  const token = header.startsWith("Bearer ") ? header.split(" ")[1] : header;
  try {
    return jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return null;
  }
};

const getCourses = async (req, res) => {
  try {
    // Ensure DB connection before processing request (for serverless)
    await connectDB();
    const user = getOptionalUser(req);
    const data = await courseService.getCourses(req.query, { fullAccess: user?.role === "admin" });
    res.json(data);
  } catch (err) {
    console.error("Get courses error:", err.message);
    res.status(400).json({ message: err.message || "Failed to fetch courses" });
  }
};

const getCourseById = async (req, res) => {
  try {
    const user = getOptionalUser(req);
    let fullAccess = false;
    if (user?.role === "admin") {
      fullAccess = true;
    } else if (user?.id) {
      fullAccess = !!(await Enrollment.exists({ student: user.id, course: req.params.id }).catch(() => null));
    }
    const course = await courseService.getCourseById(req.params.id, { fullAccess });
    res.json(course);
  } catch (err) {
    res.status(404).json({ message: err.message });
  }
};

module.exports = { getCourses, getCourseById };
