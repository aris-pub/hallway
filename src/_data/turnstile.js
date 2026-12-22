// The site key is public. It is read from the build environment so that the
// key and its secret are both set in one place, Netlify's environment settings.
module.exports = { siteKey: process.env.TURNSTILE_SITE_KEY || "" };
