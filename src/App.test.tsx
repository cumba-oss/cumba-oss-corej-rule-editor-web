import { afterEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import { server } from "./test/server";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "./test/renderWithProviders";
import { fake } from "./test/handlers";
import { anonymousView, sessionEviction } from "./api/client";
import App, { requestOrder, SEEDING_POLL_MS, storeSeeding } from "./App";

describe("App", () => {
  it("shows the login page without a session, then the editor after login, then logs out", async () => {
    const user = userEvent.setup();
    fake.sessionOpen = false;
    renderWithProviders(<App />);
    expect(await screen.findByRole("form", { name: "login" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "cumba/cumba-corej-rules" })).toBeInTheDocument();
    await user.type(screen.getByLabelText("Login name"), "alice");
    await user.type(screen.getByLabelText("Personal access token"), "tok");
    await user.click(screen.getByRole("button", { name: "Log in" }));
    // The header mounts with "… ▾" before /api/status answers: findBy* would resolve on the
    // button itself, so wait for the label, not merely the element.
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
    );
    await user.click(screen.getByRole("button", { name: "Log out" }));
    expect(await screen.findByRole("form", { name: "login" })).toBeInTheDocument();
    expect(fake.sessionOpen).toBe(false);
  });

  it("resumes an existing session straight into the editor", async () => {
    renderWithProviders(<App />);
    expect(await screen.findByRole("button", { name: "branch" })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByLabelText("family CDISC")).toBeInTheDocument());
  });

  describe("anonymous read (PLAN-feature-rule-editor-anonymous-read-ui.md)", () => {
    it("lands a visitor without a session in the read-only editor of the default branch (ANR-Q1)", async () => {
      fake.sessionOpen = false;
      fake.anonymousRead = true;
      renderWithProviders(<App />);
      await waitFor(() =>
        expect(screen.getByLabelText("mode")).toHaveTextContent("anonymous · read-only · main"),
      );
      expect(screen.queryByRole("form", { name: "login" })).not.toBeInTheDocument();
      expect(screen.getByRole("button", { name: "Log in" })).toBeInTheDocument();
      expect(screen.getByRole("button", { name: "branch" })).toBeDisabled();
      expect(await screen.findByLabelText("family CDISC")).toBeInTheDocument();
      expect(anonymousView()).toBe(true);
    });

    it("with anonymous read configured but off at load, the login page stays the landing page", async () => {
      fake.sessionOpen = false;
      fake.anonymousRead = true;
      fake.anonymousOff = true;
      renderWithProviders(<App />);
      expect(await screen.findByRole("form", { name: "login" })).toBeInTheDocument();
      expect(screen.queryByLabelText("mode")).not.toBeInTheDocument();
      expect(anonymousView()).toBe(false);
    });

    it("a SESSION_EVICTED landing cookie does not title the first login (ANR-C6)", async () => {
      const user = userEvent.setup();
      fake.sessionOpen = false;
      fake.anonymousRead = true;
      fake.evictedCookie = true;
      renderWithProviders(<App />);
      await waitFor(() =>
        expect(screen.getByLabelText("mode")).toHaveTextContent("anonymous · read-only"),
      );
      // the stale cookie's eviction was answered to the gate's session read, and forgotten
      expect(fake.evictedCookie).toBe(false);
      expect(sessionEviction()).toBeNull();
      await user.click(screen.getByRole("button", { name: "Log in" }));
      expect(await screen.findByRole("dialog", { name: "Log in" })).toBeInTheDocument();
      expect(screen.getByText(/^You are not logged in\./)).toBeInTheDocument();
      expect(screen.queryByText(/session limit/)).not.toBeInTheDocument();
    });

    it("logout with anonymous read on re-reads the info and lands on the anonymous view", async () => {
      const user = userEvent.setup();
      fake.anonymousRead = true;
      renderWithProviders(<App />);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
      );
      expect(fake.infoReads).toBe(1);
      await user.click(screen.getByRole("button", { name: "Log out" }));
      await waitFor(() =>
        expect(screen.getByLabelText("mode")).toHaveTextContent("anonymous · read-only · main"),
      );
      expect(fake.infoReads).toBe(2);
      expect(fake.sessionOpen).toBe(false);
      expect(screen.getByRole("button", { name: "Log in" })).toBeInTheDocument();
      expect(screen.queryByRole("form", { name: "login" })).not.toBeInTheDocument();
    });

    it("a session read failing otherwise than 401 shows the login page, never the anonymous view (R2)", async () => {
      fake.anonymousRead = true; // a live session's cookie, and the mode on
      server.use(
        http.get("/api/session", () =>
          HttpResponse.json(
            { status: 503, code: "HTTP_503", detail: "unavailable" },
            { status: 503, headers: { "content-type": "application/problem+json" } },
          ),
        ),
      );
      renderWithProviders(<App />);
      expect(await screen.findByRole("form", { name: "login" })).toBeInTheDocument();
      expect(screen.queryByLabelText("mode")).not.toBeInTheDocument();
      expect(anonymousView()).toBe(false);
    });

    it("logout shows the loader while the info is re-read, not the ended session's shell (R6)", async () => {
      const user = userEvent.setup();
      fake.anonymousRead = true;
      renderWithProviders(<App />);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
      );
      let answer: () => void = () => {};
      const held = new Promise<void>((resolve) => {
        answer = resolve;
      });
      server.use(
        http.get(
          "/api/info",
          async () => {
            await held;
            return HttpResponse.json({ service: "s", anonymousRead: true });
          },
          { once: true },
        ),
      );
      await user.click(screen.getByRole("button", { name: "Log out" }));
      expect(await screen.findByLabelText("Loading")).toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Log out" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "branch" })).not.toBeInTheDocument();
      answer();
      await waitFor(() =>
        expect(screen.getByLabelText("mode")).toHaveTextContent("anonymous · read-only · main"),
      );
      expect(screen.queryByLabelText("Loading")).not.toBeInTheDocument();
    });

    it("logout after anonymous read went off lands on the login page", async () => {
      const user = userEvent.setup();
      fake.anonymousRead = true;
      renderWithProviders(<App />);
      await waitFor(() =>
        expect(screen.getByRole("button", { name: "branch" })).toHaveTextContent("feature/x"),
      );
      fake.anonymousOff = true;
      await user.click(screen.getByRole("button", { name: "Log out" }));
      expect(await screen.findByRole("form", { name: "login" })).toBeInTheDocument();
      expect(fake.infoReads).toBe(2);
    });
  });

  describe("while the server seeds its metadata store", () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it("tells seeding by the engine's seeding flag, never by the reason's prose", () => {
      const info = (engine: object) => ({ engine: { languageLevel: 1, ...engine } }) as never;
      expect(storeSeeding(info({ storeAvailable: false, seeding: true }))).toBe(true);
      // a re-seed with the old store still open polls too
      expect(storeSeeding(info({ storeAvailable: true, seeding: true }))).toBe(true);
      expect(
        storeSeeding(
          info({ storeAvailable: false, seeding: false, storeReason: "store is being seeded" }),
        ),
      ).toBe(false);
      expect(storeSeeding(info({ storeAvailable: true }))).toBe(false);
      expect(storeSeeding(null)).toBe(false);
    });

    it("takes the answers of out-of-order requests in request order only", () => {
      const order = requestOrder();
      const first = order.next();
      const second = order.next();
      expect(second).toBeGreaterThan(first);
      expect(order.accept(second)).toBe(true);
      expect(order.accept(first)).toBe(false); // older than one already taken
      expect(order.accept(order.next())).toBe(true);
    });

    it("re-reads the info until the store opens, and the notice goes away without a reload", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fake.engine.info.storeAvailable = false;
      fake.engine.info.storeReason = "metadata store is being seeded (GITHUB_PKL v0.17.1)…";
      fake.engine.info.seeding = true;
      fake.engine.info.seedStatus = "seeding (GITHUB_PKL v0.17.1)…";
      renderWithProviders(<App />);
      const note = await screen.findByRole("note");
      expect(note).toHaveTextContent("being seeded");
      // the reason already says it: the seed status is not repeated without a store
      expect(note).not.toHaveTextContent("Metadata store seed:");
      fake.engine.info.storeAvailable = true;
      fake.engine.info.storeReason = "";
      fake.engine.info.seeding = false;
      fake.engine.info.seedStatus = "";
      await vi.advanceTimersByTimeAsync(SEEDING_POLL_MS);
      await waitFor(() => expect(screen.queryByRole("note")).not.toBeInTheDocument());
    });

    it("shows a failed re-seed while the old store stays open", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
      fake.engine.info.seeding = true;
      fake.engine.info.seedStatus = "seeding (GITHUB_PKL v0.18.0)…";
      renderWithProviders(<App />);
      expect(await screen.findByRole("note")).toHaveTextContent(
        "Metadata store seed: seeding (GITHUB_PKL v0.18.0)…",
      );
      expect(screen.getByRole("note")).not.toHaveTextContent("No metadata store");
      fake.engine.info.seeding = false;
      fake.engine.info.seedStatus = "seed failed (GITHUB_PKL v0.18.0): HTTP 404";
      await vi.advanceTimersByTimeAsync(SEEDING_POLL_MS);
      await waitFor(() =>
        expect(screen.getByRole("note")).toHaveTextContent(
          "Metadata store seed: seed failed (GITHUB_PKL v0.18.0): HTTP 404",
        ),
      );
    });
  });
});
