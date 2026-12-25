/** An error whose message is safe to show on the screen. */
const refuse = (status, message, extra = {}) => Object.assign(new Error(message), { status, extra });

/** Runs a route and answers with a plain reason when it fails. */
const handle = (what, fn) => async (req, res) => {
  try {
    await fn(req, res);
  } catch (error) {
    if (!error.status) console.error(`${req.method} ${req.baseUrl}:`, error.message);
    res.status(error.status || 500).json({ message: error.status ? error.message : `${what} Try again.`, ...error.extra });
  }
};

module.exports = { handle, refuse };
