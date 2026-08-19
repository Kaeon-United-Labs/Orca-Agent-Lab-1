(function () {
	"use strict";

	const POLL_MS = 4000;

	const loginScreen = document.getElementById("login-screen");
	const appScreen = document.getElementById("app-screen");
	const loginForm = document.getElementById("login-form");
	const loginError = document.getElementById("login-error");

	let pollHandle = null;

	async function tryShowApp() {
		const res = await fetch("/api/log");
		if (res.ok) {
			showApp();
			return true;
		}
		return false;
	}

	function showApp() {
		loginScreen.classList.add("hidden");
		appScreen.classList.remove("hidden");
		refresh();
		if (!pollHandle) pollHandle = setInterval(refresh, POLL_MS);
	}

	function showLogin() {
		if (pollHandle) {
			clearInterval(pollHandle);
			pollHandle = null;
		}
		appScreen.classList.add("hidden");
		loginScreen.classList.remove("hidden");
	}

	loginForm.addEventListener("submit", async (e) => {
		e.preventDefault();
		loginError.textContent = "";
		const password = document.getElementById("password").value;
		const res = await fetch("/api/login", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ password })
		});
		if (res.ok) {
			showApp();
		} else {
			loginError.textContent = "Incorrect password.";
		}
	});

	document.getElementById("logout-btn").addEventListener("click", async () => {
		await fetch("/api/logout", { method: "POST" });
		showLogin();
	});

	document.getElementById("task-form").addEventListener("submit", async (e) => {
		e.preventDefault();
		const el = document.getElementById("task-content");
		await fetch("/api/tasks", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: el.value })
		});
		el.value = "";
		refresh();
	});

	document.getElementById("note-form").addEventListener("submit", async (e) => {
		e.preventDefault();
		const el = document.getElementById("note-content");
		await fetch("/api/notes", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: JSON.stringify({ content: el.value })
		});
		el.value = "";
		refresh();
	});

	async function refresh() {
		const res = await fetch("/api/log");
		if (res.status === 401) {
			showLogin();
			return;
		}
		const data = await res.json();
		render(data);
	}

	function escapeHtml(s) {
		const div = document.createElement("div");
		div.textContent = s == null ? "" : String(s);
		return div.innerHTML;
	}

	function renderNote(note) {
		return `
			<div class="note-card ${note.ephemeral ? "ephemeral" : ""}">
				<span class="note-subtype">${escapeHtml(note.subtype)}</span>
				<div>${escapeHtml(note.content)}</div>
				<div class="meta">${escapeHtml(note.author)} &middot; ${note.time ? new Date(note.time).toLocaleString() : ""}</div>
			</div>
		`;
	}

	function renderTask(task) {
		const nonEphemeralNotes = task.notes.filter((n) => !n.ephemeral);
		return `
			<div class="task-card">
				<div class="content">
					${escapeHtml(task.content)}
					<span class="state state-${task.state}">${escapeHtml(task.state)}</span>
				</div>
				<div class="meta">${escapeHtml(task.author)} &middot; ${task.time ? new Date(task.time).toLocaleString() : ""} &middot; depth ${task.depth}</div>
				${nonEphemeralNotes.length ? `<div class="notes">${nonEphemeralNotes.map(renderNote).join("")}</div>` : ""}
				${task.children.length ? `<div class="children">${task.children.map(renderTask).join("")}</div>` : ""}
			</div>
		`;
	}

	function renderDevice(device) {
		return `
			<div class="device-card">
				<strong>${escapeHtml(device.alias)}</strong>
				${device.verified ? "" : '<span class="unverified"> (unverified)</span>'}
				<div class="meta">${escapeHtml(device.user)}@${escapeHtml(device.host)}:${device.port}</div>
				<div>${device.capabilities.map((c) => `<span class="cap">${escapeHtml(c)}</span>`).join("")}</div>
			</div>
		`;
	}

	function render(data) {
		document.getElementById("tasks").innerHTML =
			data.tasks.length > 0
				? data.tasks.map(renderTask).join("")
				: '<p class="meta">No tasks yet.</p>';

		document.getElementById("devices").innerHTML =
			data.devices.length > 0
				? data.devices.map(renderDevice).join("")
				: '<p class="meta">No devices registered yet.</p>';

		document.getElementById("general-notes").innerHTML =
			data.generalNotes.length > 0
				? data.generalNotes.map(renderNote).join("")
				: '<p class="meta">No general notes yet.</p>';
	}

	tryShowApp().then((shown) => {
		if (!shown) showLogin();
	});
})();
