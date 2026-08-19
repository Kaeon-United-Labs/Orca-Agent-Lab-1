"use strict";

const { MongoClient } = require("mongodb");

let client = null;
let collection = null;

async function connect(config) {
	client = new MongoClient(config.mongoUrl);
	await client.connect();
	const db = client.db(config.mongoDb);
	collection = db.collection(config.mongoCollection);
	return collection;
}

function getCollection() {
	if (!collection) {
		throw new Error("Database not connected. Call connect(config) first.");
	}
	return collection;
}

async function close() {
	if (client) {
		await client.close();
	}
}

module.exports = { connect, getCollection, close };
