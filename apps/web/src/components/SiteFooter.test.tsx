import { render, screen } from "@testing-library/react";
import { version } from "../../../../package.json";
import { SiteFooter } from "./SiteFooter";

test("shows the root package.json version", () => {
  render(<SiteFooter />);
  expect(screen.getByRole("contentinfo")).toHaveTextContent(`Seat Finder ${version}`);
});
