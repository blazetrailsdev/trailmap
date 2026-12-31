import { ActionDispatch } from "@blazetrails/actionpack";
import { Trails } from "@blazetrails/trailties";
import { expect, it } from "vitest";
import { OmniauthCallbacksController } from "../../../app/controllers/users/omniauth-callbacks-controller.ts";

// The redirect itself is test/requests/sign-in.test.ts, which needs alpha0.20.
it("sends a refused sign-in to the sign-in page", async () => {
  await Trails.application!.reloadRoutesUnlessLoaded();
  const controller = new OmniauthCallbacksController();
  controller.request = new ActionDispatch.Request({ HTTP_HOST: "www.example.com" });
  expect(controller["afterOmniauthFailurePathFor"]("user")).toBe("/users/sign-in");
});
