"use strict";

const express = require("express");
const log = require("../log");
const { buildView } = require("./viewModel");

const OPERATOR_AUTHOR = "human-operator";

function buildApiRouter(collection) {
	const router = express.Router();

	router.get("/log", async (req, res) => {
		const fullLog = await log.fetchAll(collection);
		res.json(buildView(fullLog));
	});

	router.post("/tasks", async (req, res) => {
		const { content } = req.body || {};
		if (!content || typeof content !== "string") {
			return res.status(400).json({ error: "content is required." });
		}
		const entry = await log.append(collection, {
			content,
			primaryTag: "orca-task",
			author: OPERATOR_AUTHOR
		});
		res.json({ id: String(entry._id) });
	});

	router.post("/notes", async (req, res) => {
		const { content } = req.body || {};
		if (!content || typeof content !== "string") {
			return res.status(400).json({ error: "content is required." });
		}
		const entry = await log.append(collection, {
			content,
			primaryTag: "orca-note",
			author: OPERATOR_AUTHOR
		});
		res.json({ id: String(entry._id) });
	});

	return router;
}

module.exports = { buildApiRouter };
