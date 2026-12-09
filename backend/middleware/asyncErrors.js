/**
 * Express 4 does not catch errors thrown inside async route handlers: the request
 * would hang until the client gives up. With every database call now async, send
 * those errors to the normal error handler (next(err)) instead. Load once, before
 * any routes are defined.
 */
const Layer = require('express/lib/router/layer');

if (!Layer.prototype.__asyncErrorsPatched) {
  const original = Layer.prototype.handle_request;
  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return original.call(this, req, res, next);
    try {
      const out = fn(req, res, next);
      if (out && typeof out.then === 'function') {
        out.then(undefined, (err) => next(err || new Error('Request failed')));
      }
    } catch (err) {
      next(err);
    }
    return undefined;
  };
  Layer.prototype.__asyncErrorsPatched = true;
}

process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason && reason.stack ? reason.stack : reason);
});
