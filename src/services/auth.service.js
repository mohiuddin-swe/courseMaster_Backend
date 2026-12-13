// authentication service

const bcrypt = require("bcrypt");
const User = require("../models/User");
const generateToken = require("../utils/generateToken");
const { sendWelcomeEmail } = require("./email.service");

const register = async ({ name, email, password, adminKey }) => {
  const normalizedEmail = email.trim().toLowerCase();
  const exists = await User.findOne({ email: normalizedEmail });
  if (exists) throw new Error("Email already registered");

  // Role is never taken from the request body. Admin role is granted only
  // when a valid ADMIN_REGISTRATION_KEY is supplied.
  let role = "student";
  if (adminKey) {
    const expectedKey = process.env.ADMIN_REGISTRATION_KEY;
    if (!expectedKey || adminKey !== expectedKey) {
      throw new Error("Invalid admin registration key");
    }
    role = "admin";
  }

  const passwordHash = await bcrypt.hash(password, 10);

  const user = await User.create({
    name: name.trim(),
    email: normalizedEmail,
    passwordHash,
    role,
  });

  const token = generateToken({ id: user._id, role: user.role });

  // Send welcome email (non-blocking - don't wait for it)
  sendWelcomeEmail(user.email, user.name).catch(err => {
    console.error('Email sending failed (non-critical):', err.message);
  });

  return {
    token,
    user: { id: user._id, name: user.name, email: user.email, role: user.role },
  };
};

const login = async ({ email, password }) => {
  const user = await User.findOne({ email: email.trim().toLowerCase() });
  if (!user) throw new Error("Invalid email or password");

  const match = await bcrypt.compare(password, user.passwordHash);
  if (!match) throw new Error("Invalid email or password");

  if (user.isBanned) {
    const err = new Error("Your account has been banned. Please contact support.");
    err.statusCode = 403;
    throw err;
  }

  const token = generateToken({ id: user._id, role: user.role });

  return {
    token,
    user: { id: user._id, name: user.name, email: user.email, role: user.role },
  };
};

const getMe = async (userId) => {
  const user = await User.findById(userId).select("-passwordHash");
  if (!user) throw new Error("User not found");
  if (user.isBanned) {
    const err = new Error("Your account has been banned. Please contact support.");
    err.statusCode = 403;
    throw err;
  }
  return user;
};

module.exports = { register, login, getMe };
