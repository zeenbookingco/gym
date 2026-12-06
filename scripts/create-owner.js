// Creates (or resets) the platform owner login: npm run create-owner -- you@example.com "Your Name" "password"
const { one, run } = require('../lib/db');
const { hashPassword } = require('../lib/auth');

const [email, name, password] = process.argv.slice(2);
if (!email || !name || !password || password.length < 8) {
  console.error('Usage: npm run create-owner -- you@example.com "Your Name" "a password of 8+ characters"');
  process.exit(1);
}
const u = one('SELECT id FROM users WHERE email=?', email);
if (u) run("UPDATE users SET name=?, password_hash=?, role='platform', gym_id=NULL, active=1 WHERE id=?", name, hashPassword(password), u.id);
else run("INSERT INTO users (email, name, password_hash, role) VALUES (?,?,?,'platform')", email, name, hashPassword(password));
console.log(`Platform owner ${email} is ready. Sign in and open /platform.`);
