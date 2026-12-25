// =====================================================================
//  AUTHENTICATION
// =====================================================================
//  Two different questions, often confused:
//
//    Authentication = WHO ARE YOU?        -> handled by the token
//    Authorisation  = WHAT MAY YOU DO?    -> handled by agentOnly()
//                                            and the ownership checks
//                                            inside server.js
// =====================================================================

const jwt = require('jsonwebtoken');

// The secret is what signs tokens. Anyone who knows it can forge a
// token for any user, so it must never be committed to Git.
const SECRET = process.env.JWT_SECRET || 'dev-secret-change-me';


// ---------------------------------------------------------------------
//  sign(user) -> a token string
// ---------------------------------------------------------------------
//  HOW A JWT WORKS
//  It is three parts separated by dots: header.payload.signature
//
//  The payload is NOT encrypted - anyone can decode and read it.
//  (Try pasting a token into jwt.io.)  So never put anything secret
//  in it. What it IS, is tamper-proof: the signature is made with our
//  secret, so if someone edits "role":"user" to "role":"agent", the
//  signature stops matching and jwt.verify rejects it.
//
//  This is why we can trust req.user.role without hitting the database
//  on every single request.
// ---------------------------------------------------------------------
function sign(user) {
  return jwt.sign(
    { id: user.id, email: user.email, role: user.role, name: user.name },
    SECRET,
    { expiresIn: '8h' }   // a stolen token stops working after 8 hours
  );
}


// ---------------------------------------------------------------------
//  required  - Express middleware
// ---------------------------------------------------------------------
//  WHAT IS MIDDLEWARE?
//  A function that runs BEFORE the route handler. It can either
//  reject the request, or call next() to let it continue.
//
//  Putting this on a route means "you must be signed in for this":
//      app.get('/api/tickets', auth.required, handler)
//
//  It also attaches req.user, so every handler afterwards knows who
//  is asking without repeating the token logic.
// ---------------------------------------------------------------------
function required(req, res, next) {
  // The browser sends:  Authorization: Bearer eyJhbGciOi...
  const header = req.headers.authorization || '';
  const token  = header.startsWith('Bearer ') ? header.slice(7) : null;

  if (!token) {
    return res.status(401).json({ error: 'You are not signed in' });
  }

  try {
    // verify() checks the signature AND the expiry. It throws if
    // either fails, which is why this sits in a try/catch.
    req.user = jwt.verify(token, SECRET);
    next();                       // all good - carry on to the handler
  } catch (_) {
    res.status(401).json({ error: 'Your session has expired, sign in again' });
  }
}


// ---------------------------------------------------------------------
//  agentOnly  - Express middleware
// ---------------------------------------------------------------------
//  Must run AFTER `required`, because it reads req.user, which
//  `required` is what sets.
//
//      app.patch('/api/tickets/:id', auth.required, auth.agentOnly, handler)
//
//  401 vs 403, a distinction worth getting right:
//      401 = we do not know who you are     (sign in)
//      403 = we know exactly who you are,
//            and you are not allowed        (signing in again won't help)
// ---------------------------------------------------------------------
function agentOnly(req, res, next) {
  if (req.user.role !== 'agent') {
    return res.status(403).json({ error: 'Only support agents can do that' });
  }
  next();
}

module.exports = { sign, required, agentOnly };
