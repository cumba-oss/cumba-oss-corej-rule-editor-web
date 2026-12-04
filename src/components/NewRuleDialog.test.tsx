import { describe, expect, it, vi } from "vitest";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderWithProviders } from "../test/renderWithProviders";
import { fake } from "../test/handlers";
import { NewRuleDialog, validRuleId } from "./NewRuleDialog";

describe("validRuleId", () => {
  it("requires the family prefix and the id alphabet", () => {
    expect(validRuleId("", "CDISC")).toMatch(/Enter/);
    expect(validRuleId("cdisc-x", "CDISC")).toMatch(/upper-case/);
    expect(validRuleId("FDA-X1", "CDISC")).toMatch(/start with CDISC-/);
    expect(validRuleId("CDISC-", "CDISC")).toMatch(/after the dash/);
    expect(validRuleId("CDISC-CG9999", "CDISC")).toBeNull();
    // the .n split of the SEND rules is an id the corpus holds
    expect(validRuleId("CDISC-SEND-0002.1", "CDISC")).toBeNull();
  });
});

function dialog(family: string | null, existingIds: string[] = [], openIds: string[] = []) {
  const onCreate = vi.fn();
  renderWithProviders(
    <NewRuleDialog
      family={family}
      existingIds={existingIds}
      openIds={openIds}
      onCreate={onCreate}
      onCancel={vi.fn()}
    />,
  );
  return onCreate;
}

describe("NewRuleDialog", () => {
  it("starts from the family prefix, upper-cases input, refuses a taken id, creates from the server's template", async () => {
    const user = userEvent.setup();
    const onCreate = dialog("CDISC", ["CDISC-CG0270"], ["CDISC-CG0300"]);
    const input = screen.getByLabelText("Rule id");
    expect(input).toHaveValue("CDISC-");
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    await user.type(input, "cg0270");
    expect(input).toHaveValue("CDISC-CG0270");
    expect(screen.getByText("A rule with this id exists.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    await user.type(input, "1");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      family: "CDISC",
      checkPath: "rules-src/checks/CDISC/CDISC-CG02701.yaml",
      docsPath: "rules-src/docs/CDISC/CDISC-CG02701.yaml",
    });
    // the open unsaved ids travel with the request
    expect(fake.templateRequests).toEqual([{ id: "CDISC-CG02701", openIds: ["CDISC-CG0300"] }]);
  });

  it("refuses an id open in an unsaved tab, never re-activating it silently", async () => {
    const user = userEvent.setup();
    const onCreate = dialog("FDA", [], ["FDA-SD9999"]);
    await user.type(screen.getByLabelText("Rule id"), "SD9999");
    expect(screen.getByText("A rule with this id is open in an unsaved tab.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create" })).toBeDisabled();
    expect(onCreate).not.toHaveBeenCalled();
    expect(fake.templateRequests).toHaveLength(0);
  });

  it("shows the server's warnings before Create, and creates on the second click", async () => {
    const user = userEvent.setup();
    fake.templateWarnings = ["This id is named in 2 corpus files (first: registers/x.tsv)."];
    const onCreate = dialog("COREJ");
    expect(screen.getByText("Reserve the id in your id registry first.")).toBeInTheDocument();
    await user.type(screen.getByLabelText("Rule id"), "SDTM-0042");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText(/named in 2 corpus files/)).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Create anyway" }));
    expect(onCreate).toHaveBeenCalledTimes(1);
    expect(fake.templateRequests).toHaveLength(1);
  });

  it("a refused id shows the server's reason and opens nothing", async () => {
    const user = userEvent.setup();
    fake.nextTemplateProblem = {
      status: 400,
      code: "BAD_REQUEST",
      detail: "COREJ-SDTM-0009-A: COREJ ids have no suffix",
    };
    const onCreate = dialog("COREJ");
    await user.type(screen.getByLabelText("Rule id"), "SDTM-0009-A");
    await user.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText(/COREJ ids have no suffix/)).toBeInTheDocument();
    expect(onCreate).not.toHaveBeenCalled();
  });

  it("new rule in a package: the title names it and the template is asked with the prefill", async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    renderWithProviders(
      <NewRuleDialog
        family="CDISC"
        prefill={{ standard: "TIG-SDTM", version: "1.0" }}
        existingIds={[]}
        openIds={[]}
        onCreate={onCreate}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText("New rule in CDISC · TIG-SDTM 1.0")).toBeInTheDocument();
    expect(screen.getByText(/names the package TIG-SDTM 1.0 in its Standards/)).toBeVisible();
    await user.type(screen.getByLabelText("Rule id"), "CG9001");
    await user.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1));
    expect(fake.templateRequests).toEqual([
      { id: "CDISC-CG9001", openIds: [], standard: "TIG-SDTM", version: "1.0" },
    ]);
  });

  it("is closed for a null family", () => {
    dialog(null);
    expect(screen.queryByLabelText("Rule id")).not.toBeInTheDocument();
  });
});
