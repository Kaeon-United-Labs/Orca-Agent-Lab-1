"use strict";

/**
 * http_request follows the HTTP JSON format (AutoCORS §2.1.1): input and
 * output are shaped as { request: {...} } / { response: {...} } objects
 * with optional headers/body, rather than a bespoke schema.
 */
async function httpRequest(context, { request, headers, body }) {
	const res = await fetch(request.uri, {
		method: request.method,
		headers: headers || {},
		body: body !== undefined ? body : undefined
	});

	const responseHeaders = {};
	res.headers.forEach((value, key) => {
		responseHeaders[key] = value;
	});

	const responseBody = await res.text();

	return {
		response: {
			version: request.version || "HTTP/1.1",
			status: String(res.status),
			reason: res.statusText || ""
		},
		headers: responseHeaders,
		body: responseBody
	};
}

module.exports = { httpRequest };
