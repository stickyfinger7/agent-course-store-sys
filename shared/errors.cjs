'use strict';

function fail(statusCode, message) {
  throw Object.assign(new Error(message), { statusCode });
}

module.exports = { fail };
