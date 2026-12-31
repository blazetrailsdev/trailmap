import { describe, expect, it } from "vitest";
import { ApplicationHelper } from "../../app/helpers/application-helper.ts";
import { signInDisabled, signInEnabled } from "../support/sign-in.ts";

const { navMark } = ApplicationHelper;
const on = (path: string, method = "GET") => ({ request: { path, method } });

describe("ApplicationHelper", () => {
  it("sign_in_enabled? follows the OIDC settings", () => {
    expect(ApplicationHelper.isSignInEnabled()).toBe(false);
    signInEnabled();
    try {
      expect(ApplicationHelper.isSignInEnabled()).toBe(true);
    } finally {
      signInDisabled();
    }
  });

  it("nav_mark marks the exact page and the section a page is in", () => {
    expect(navMark("/rfcs", "/rfcs")).toBe("page");
    expect(navMark("/rfcs", "/rfc/0234-no-void-promises")).toBe("section");
    expect(navMark("/backlog", "/story/a-story")).toBe("section");
    expect(navMark("/packages", "/packages/activerecord/files")).toBe("section");
    expect(navMark("/sessions", "/panes/42")).toBe("section");
    expect(navMark("/packages", "/packagesx")).toBeNull();
    expect(navMark("/rfcs", "/backlog")).toBeNull();
  });

  it("nav_mark reads the request, marking only a GET or HEAD", () => {
    expect(navMark.call(on("/rfcs"), "/rfcs")).toBe("page");
    expect(navMark.call(on("/rfcs", "HEAD"), "/rfcs")).toBe("page");
    expect(navMark.call(on("/rfcs", "POST"), "/rfcs")).toBeNull();
    expect(() => navMark.call({}, "/rfcs")).toThrow(/Request object/);
  });

  it("nav_mark unescapes both sides", () => {
    expect(navMark("/rfcs", "/rfc%73")).toBe("page");
    expect(navMark("/packages", "/packages/a%20b")).toBe("section");
    expect(navMark("/rfcs/", "/rfcs")).toBe("page");
    expect(navMark("/sessions/", "/panes/42")).toBe("section");
  });

  it("document_title joins the parts, drops the blank ones and ends with the site", async () => {
    const set: string[] = [];
    const view = { contentFor: async (name: string, content: string) => void set.push(name, content) };
    await ApplicationHelper.documentTitle.call(view, "Backlog", null, false, undefined, " ", "page 2 of 3");
    expect(set).toEqual(["title", "Backlog · page 2 of 3 · trailmap"]);
  });

  it("page_of names a page past the first", () => {
    expect(ApplicationHelper.pageOf({ page: 1, pages: 3 })).toBe("");
    expect(ApplicationHelper.pageOf({ page: 2, pages: 3 })).toBe("page 2 of 3");
  });

  it("rfc_number is the number that leads the id, else the id", () => {
    expect(ApplicationHelper.rfcNumber("0136-trailmap")).toBe("RFC 0136");
    expect(ApplicationHelper.rfcNumber("draft")).toBe("RFC draft");
  });
});
