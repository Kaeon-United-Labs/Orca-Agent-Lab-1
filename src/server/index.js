"use strict";

const path = require("path");
const express = require("express");
const cookieParser = require("cookie-parser");
const auth = require("./auth");
const { buildApiRouter } = require("./routes");

function createServer(collection, config) {
	const app = express();

	app.use(express.json());
	app.use(cookieParser());

	app.post("/api/login", auth.login(config));
	app.post("/api/logout", auth.logout());

	app.use("/api", auth.requireAuth(config), buildApiRouter(collection));

	app.use(express.static(path.join(__dirname, "public")));

	return app;
}

function start(collection, config) {
	const app = createServer(collection, config);
	return app.listen(config.port, () => {
		// eslint-disable-next-line no-console
		console.log(`Orca Reach frontend listening on port ${config.port}`);
	});
}

module.exports = { createServer, start };
