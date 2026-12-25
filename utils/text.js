/** User text must be matched literally, never run as a pattern. */
const escapeRegex = (value) => String(value ?? "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

module.exports = { escapeRegex };
