/**
 * Database Error Handler Middleware
 * Handles database connection errors, retries, and provides user-friendly messages
 */

// 1 second

/**
 * Get user-friendly error message
 */
function getUserFriendlyMessage(error) {
  if (error.code === 11000) {
    return "A record with this information already exists";
  }

  if (error.code === 121) {
    return "The data provided is invalid";
  }

  if (error.name === "ValidationError") {
    return "Please check your input and try again";
  }

  if (error.name === "CastError") {
    return "Invalid data format provided";
  }

  if (error.message && error.message.includes("connection")) {
    return "Database connection error. Please try again";
  }

  if (error.message && error.message.includes("timeout")) {
    return "Request timed out. Please try again";
  }

  return "An error occurred while processing your request";
}

/**
 * Database error handler middleware
 */
function dbErrorHandler(err, req, res, next) {
  console.error("❌ Database error:", err);

  // Get user-friendly message
  const userMessage = getUserFriendlyMessage(err);

  // Determine status code
  let statusCode = 500;
  if (err.code === 11000) {
    statusCode = 409; // Conflict
  } else if (err.name === "ValidationError" || err.code === 121) {
    statusCode = 400; // Bad Request
  } else if (err.name === "CastError") {
    statusCode = 400; // Bad Request
  }

  // Send error response
  res.status(statusCode).json({
    message: userMessage,
    error: process.env.NODE_ENV === "development" ? err.message : undefined,
    code: err.code,
  });
}

module.exports = {
  dbErrorHandler,
};

