"use strict";

const jwt = require("jsonwebtoken");

const COOKIE_NAME = "orca_session";

function login(config) {
	return (req, res) => {
		const { password } = req.body || {};
		if (password !== config.uiPassword) {
			return res.status(401).json({ error: "Incorrect password." });
		}
		const token = jwt.sign({ authenticated: true }, config.jwtSecret, { expiresIn: "12h" });
		res.cookie(COOKIE_NAME, token, {
			httpOnly: true,
			sameSite: "strict",
			maxAge: 12 * 60 * 60 * 1000
		});
		res.json({ ok: true });
	};
}

function logout() {
	return (req, res) => {
		res.clearCookie(COOKIE_NAME);
		res.json({ ok: true });
	};
}

function requireAuth(config) {
	return (req, res, next) => {
		const token = req.cookies && req.cookies[COOKIE_NAME];
		if (!token) return res.status(401).json({ error: "Not authenticated." });
		try {
			jwt.verify(token, config.jwtSecret);
			next();
		} catch (_) {
			res.status(401).json({ error: "Session invalid or expired." });
		}
	};
}

module.exports = { login, logout, requireAuth, COOKIE_NAME };
