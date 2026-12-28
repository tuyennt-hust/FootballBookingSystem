// Express 4 does not forward rejected promises. Only wrap terminal handlers:
// the action owns the response and this adapter alone owns next(error).
function asyncHandler(action) {
  return async function handleRequest(req, res, next) {
    try {
      return await action(req, res);
    } catch (error) {
      return next(error);
    }
  };
}

function jsonHandler(load, status) {
  return asyncHandler(async (req, res) => {
    const data = await load(req);
    if (status) res.status(status);
    return res.json({ success: true, data });
  });
}

function moduleStatus(name, service) {
  return asyncHandler(async (req, res) => {
    const data = await service.getStatus();
    return res.json({ success: true, module: name, data });
  });
}

module.exports = { asyncHandler, jsonHandler, moduleStatus };
