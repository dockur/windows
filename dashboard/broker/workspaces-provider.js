import crypto from "node:crypto";
import {
  WorkSpacesClient,
  CreateWorkspacesCommand,
  DescribeWorkspacesCommand,
  StartWorkspacesCommand,
  StopWorkspacesCommand,
  TerminateWorkspacesCommand
} from "@aws-sdk/client-workspaces";

const TRUE = "true";

function required(name, value) {
  if (!value || typeof value !== "string") throw new Error(name + " is required");
  return value;
}

function ownerTag(subject) {
  return crypto.createHash("sha256").update(subject, "utf8").digest("hex").slice(0, 32);
}

function workspaceIdFrom(result) {
  const item = result?.PendingRequests?.[0];
  const failure = result?.FailedRequests?.[0];
  if (failure) {
    throw new Error("AWS rejected the WorkSpaces request: " + (failure.ErrorCode || "unknown error") + (failure.ErrorMessage ? " — " + failure.ErrorMessage : ""));
  }
  if (item?.ErrorCode) {
    throw new Error("AWS rejected the WorkSpaces request: " + item.ErrorCode);
  }
  if (!item?.WorkspaceId) {
    throw new Error("AWS did not return a WorkSpace ID; check the directory, user, bundle, and account limits.");
  }
  return item.WorkspaceId;
}

/**
 * AWS WorkSpaces Personal adapter.
 *
 * Pass an AWS SDK WorkSpacesClient configured with the default credential
 * provider chain (for example, an EC2/ECS task role). Never pass browser
 * credentials or long-lived access keys from a client.
 */
export function createWorkSpacesProvider({ client, env = process.env }) {
  const awsClient = client || new WorkSpacesClient({ region: required("AWS_REGION", env.AWS_REGION) });
  if (typeof awsClient.send !== "function") throw new Error("An AWS WorkSpaces client is required");

  function configuration() {
    if (env.AWS_WORKSPACES_ENABLED !== TRUE) {
      const error = new Error("AWS WorkSpaces provisioning is disabled until an operator enables it.");
      error.code = "PROVIDER_DISABLED";
      throw error;
    }
    return {
      region: required("AWS_REGION", env.AWS_REGION),
      directoryId: required("AWS_WORKSPACES_DIRECTORY_ID", env.AWS_WORKSPACES_DIRECTORY_ID),
      bundleId: required("AWS_WORKSPACES_BUNDLE_ID", env.AWS_WORKSPACES_BUNDLE_ID),
      autoStopMinutes: (() => {
        const requested = Number(env.AWS_WORKSPACES_AUTOSTOP_MINUTES || 60);
        const bounded = Number.isFinite(requested) ? Math.min(Math.max(requested, 60), 360) : 60;
        return Math.round(bounded / 60) * 60;
      })()
    };
  }

  async function createForLinkedIdentity({ oidcSubject, directoryUserName, requestId }) {
    const config = configuration();
    required("oidcSubject", oidcSubject);
    required("directoryUserName", directoryUserName);
    required("requestId", requestId);
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(directoryUserName)) {
      throw new Error("The linked directory username has an invalid format.");
    }
    // The OIDC subject is never used as an AWS directory username. A trusted,
    // operator-approved identity link must be resolved before calling here.
    const response = await awsClient.send(new CreateWorkspacesCommand({
      Workspaces: [{
        DirectoryId: config.directoryId,
        UserName: directoryUserName,
        BundleId: config.bundleId,
        WorkspaceProperties: {
          RunningMode: "AUTO_STOP",
          RunningModeAutoStopTimeoutInMinutes: config.autoStopMinutes
        },
        Tags: [
          { Key: "ApexCloudManaged", Value: "true" },
          { Key: "ApexCloudOwner", Value: ownerTag(oidcSubject) },
          { Key: "ApexCloudRequest", Value: requestId.slice(0, 64) }
        ]
      }]
    }));
    return {
      workspaceId: workspaceIdFrom(response),
      directoryId: config.directoryId,
      directoryUserName,
      state: "PENDING"
    };
  }

  async function describe(workspaceId) {
    required("workspaceId", workspaceId);
    const response = await awsClient.send(new DescribeWorkspacesCommand({ WorkspaceIds: [workspaceId] }));
    const item = response?.Workspaces?.[0];
    if (!item) return null;
    return {
      workspaceId: item.WorkspaceId,
      state: item.State,
      computerName: item.ComputerName || null,
      bundleId: item.BundleId || null,
      runningMode: item.WorkspaceProperties?.RunningMode || null,
      failureReason: item.ErrorCode ? {
        code: item.ErrorCode,
        message: item.ErrorMessage || null
      } : null
    };
  }

  async function start(workspaceId) {
    required("workspaceId", workspaceId);
    const response = await awsClient.send(new StartWorkspacesCommand({
      StartWorkspaceRequests: [{ WorkspaceId: workspaceId }]
    }));
    const failure = response?.FailedRequests?.[0];
    if (failure) throw new Error("AWS could not start the WorkSpace: " + (failure.ErrorCode || "unknown error"));
    return { workspaceId, state: "STARTING" };
  }

  async function stop(workspaceId) {
    required("workspaceId", workspaceId);
    const response = await awsClient.send(new StopWorkspacesCommand({
      StopWorkspaceRequests: [{ WorkspaceId: workspaceId }]
    }));
    const failure = response?.FailedRequests?.[0];
    if (failure) throw new Error("AWS could not stop the WorkSpace: " + (failure.ErrorCode || "unknown error"));
    return { workspaceId, state: "STOPPING" };
  }

  async function terminate(workspaceId) {
    required("workspaceId", workspaceId);
    const response = await awsClient.send(new TerminateWorkspacesCommand({
      TerminateWorkspaceRequests: [{ WorkspaceId: workspaceId }]
    }));
    const failure = response?.FailedRequests?.[0];
    if (failure) throw new Error("AWS could not terminate the WorkSpace: " + (failure.ErrorCode || "unknown error"));
    return { workspaceId, state: "TERMINATING" };
  }

  return Object.freeze({ createForLinkedIdentity, describe, start, stop, terminate });
}
