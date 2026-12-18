import test from "node:test";
import assert from "node:assert/strict";
import {
  CreateWorkspacesCommand,
  DescribeWorkspacesCommand,
  StartWorkspacesCommand,
  StopWorkspacesCommand,
  TerminateWorkspacesCommand
} from "@aws-sdk/client-workspaces";
import { createWorkSpacesProvider } from "./workspaces-provider.js";

const env = {
  AWS_WORKSPACES_ENABLED: "true",
  AWS_REGION: "us-east-1",
  AWS_WORKSPACES_DIRECTORY_ID: "d-1234567890",
  AWS_WORKSPACES_BUNDLE_ID: "wsb-example",
  AWS_WORKSPACES_AUTOSTOP_MINUTES: "60"
};

function fakeClient(handler) {
  const calls = [];
  return {
    calls,
    async send(command) {
      calls.push(command);
      return handler(command);
    }
  };
}

test("provisioning stays disabled by default", async () => {
  const client = fakeClient(() => ({}));
  const provider = createWorkSpacesProvider({ client, env: { ...env, AWS_WORKSPACES_ENABLED: "false" } });
  await assert.rejects(
    provider.createForLinkedIdentity({ oidcSubject: "user-1", directoryUserName: "apex-user-1", requestId: "req-1" }),
    { code: "PROVIDER_DISABLED" }
  );
  assert.equal(client.calls.length, 0);
});

test("create requires a trusted directory identity link", async () => {
  const client = fakeClient(() => ({ PendingRequests: [{ WorkspaceId: "ws-123" }] }));
  const provider = createWorkSpacesProvider({ client, env });
  await assert.rejects(
    provider.createForLinkedIdentity({ oidcSubject: "user-1", requestId: "req-1" }),
    /directoryUserName is required/
  );
  assert.equal(client.calls.length, 0);
});

test("create uses the mapped directory username and auto-stop", async () => {
  const client = fakeClient((command) => {
    assert.ok(command instanceof CreateWorkspacesCommand);
    const item = command.input.Workspaces[0];
    assert.equal(item.DirectoryId, env.AWS_WORKSPACES_DIRECTORY_ID);
    assert.equal(item.UserName, "apex-user-1");
    assert.equal(item.WorkspaceProperties.RunningMode, "AUTO_STOP");
    assert.equal(item.WorkspaceProperties.RunningModeAutoStopTimeoutInMinutes, 60);
    assert.equal(item.Tags.find((tag) => tag.Key === "ApexCloudOwner").Value.length, 32);
    return { PendingRequests: [{ WorkspaceId: "ws-123" }] };
  });
  const provider = createWorkSpacesProvider({ client, env });
  const result = await provider.createForLinkedIdentity({
    oidcSubject: "oidc-subject-private",
    directoryUserName: "apex-user-1",
    requestId: "req-1"
  });
  assert.equal(result.workspaceId, "ws-123");
  assert.equal(result.state, "PENDING");
});

test("create surfaces AWS failed requests instead of hiding the cause", async () => {
  const client = fakeClient(() => ({
    FailedRequests: [{ ErrorCode: "InvalidParameterValues", ErrorMessage: "Directory user is not valid" }]
  }));
  const provider = createWorkSpacesProvider({ client, env });
  await assert.rejects(
    provider.createForLinkedIdentity({
      oidcSubject: "user-1",
      directoryUserName: "apex-user-1",
      requestId: "req-1"
    }),
    /InvalidParameterValues/
  );
});

test("auto-stop timeout is rounded to an AWS-supported 60-minute interval", async () => {
  const client = fakeClient((command) => {
    const item = command.input.Workspaces[0];
    assert.equal(item.WorkspaceProperties.RunningModeAutoStopTimeoutInMinutes, 120);
    return { PendingRequests: [{ WorkspaceId: "ws-123" }] };
  });
  const provider = createWorkSpacesProvider({
    client,
    env: { ...env, AWS_WORKSPACES_AUTOSTOP_MINUTES: "95" }
  });
  await provider.createForLinkedIdentity({
    oidcSubject: "user-1",
    directoryUserName: "apex-user-1",
    requestId: "req-1"
  });
});

test("describe returns a safe desktop status", async () => {
  const client = fakeClient((command) => {
    assert.ok(command instanceof DescribeWorkspacesCommand);
    return { Workspaces: [{ WorkspaceId: "ws-123", State: "AVAILABLE", BundleId: "wsb-1", WorkspaceProperties: { RunningMode: "AUTO_STOP" } }] };
  });
  const provider = createWorkSpacesProvider({ client, env });
  assert.deepEqual(await provider.describe("ws-123"), {
    workspaceId: "ws-123", state: "AVAILABLE", computerName: null, bundleId: "wsb-1",
    runningMode: "AUTO_STOP", failureReason: null
  });
});

test("start, stop, and terminate use the matching AWS operations", async () => {
  const client = fakeClient((command) => {
    assert.ok(
      command instanceof StartWorkspacesCommand ||
      command instanceof StopWorkspacesCommand ||
      command instanceof TerminateWorkspacesCommand
    );
    return {};
  });
  const provider = createWorkSpacesProvider({ client, env });
  assert.equal((await provider.start("ws-123")).state, "STARTING");
  assert.equal((await provider.stop("ws-123")).state, "STOPPING");
  assert.equal((await provider.terminate("ws-123")).state, "TERMINATING");
  assert.equal(client.calls.length, 3);
});
