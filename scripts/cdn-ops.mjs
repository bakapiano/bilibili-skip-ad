import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import process from "node:process";
import { pathToFileURL } from "node:url";

const DEFAULT_CREDENTIAL_PATH = path.resolve(process.cwd(), ".runtime/AccessKey-aliyun.csv");

function percentEncode(value) {
  return encodeURIComponent(String(value))
    .replace(/!/g, "%21")
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29")
    .replace(/\*/g, "%2A");
}

function loadAliyunCredentials(csvPath = DEFAULT_CREDENTIAL_PATH) {
  const envId = process.env.ALIYUN_ACCESS_KEY_ID;
  const envSecret = process.env.ALIYUN_ACCESS_KEY_SECRET;
  if (envId && envSecret) {
    return { accessKeyId: envId.trim(), accessKeySecret: envSecret.trim() };
  }
  const raw = fs.readFileSync(csvPath, "utf8").replace(/^\uFEFF/, "");
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error(`Invalid Aliyun credential CSV: ${csvPath}`);
  }
  const headers = lines[0].split(",").map((h) => h.trim().toLowerCase());
  const values = lines[1].split(",").map((v) => v.trim());
  const idIndex = headers.findIndex((h) => h.includes("id"));
  const secretIndex = headers.findIndex((h) => h.includes("secret"));
  if (idIndex < 0 || secretIndex < 0 || !values[idIndex] || !values[secretIndex]) {
    throw new Error(`Missing AccessKey ID/Secret columns in: ${csvPath}`);
  }
  return {
    accessKeyId: values[idIndex],
    accessKeySecret: values[secretIndex],
  };
}

function buildSignedBody(method, params, credentials) {
  const allParams = {
    Format: "JSON",
    AccessKeyId: credentials.accessKeyId,
    SignatureMethod: "HMAC-SHA1",
    Timestamp: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    SignatureVersion: "1.0",
    SignatureNonce: crypto.randomUUID(),
    ...params,
  };
  const sortedKeys = Object.keys(allParams).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const canonicalQuery = sortedKeys
    .map((key) => `${percentEncode(key)}=${percentEncode(allParams[key])}`)
    .join("&");
  const stringToSign = `${method.toUpperCase()}&${percentEncode("/")}&${percentEncode(canonicalQuery)}`;
  const signature = crypto
    .createHmac("sha1", `${credentials.accessKeySecret}&`)
    .update(stringToSign)
    .digest("base64");
  return `${canonicalQuery}&Signature=${percentEncode(signature)}`;
}

async function callOpenApi(endpoint, version, action, actionParams = {}) {
  const credentials = loadAliyunCredentials();
  const body = buildSignedBody(
    "POST",
    {
      Version: version,
      Action: action,
      ...actionParams,
    },
    credentials,
  );
  let response;
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
        },
        body,
      });
      break;
    } catch (error) {
      lastError = error;
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
      }
    }
  }
  if (!response) {
    throw new Error(`Aliyun OpenAPI ${action} network error: ${lastError?.message || lastError}`, {
      cause: lastError,
    });
  }
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new Error(`Non-JSON OpenAPI response (${response.status}): ${text.slice(0, 300)}`, {
      cause: error,
    });
  }
  if (!response.ok || data.Code) {
    const code = data.Code || `HTTP_${response.status}`;
    const message = data.Message || text.slice(0, 300);
    const err = new Error(`Aliyun OpenAPI ${action} failed [${code}]: ${message}`);
    err.code = code;
    err.data = data;
    throw err;
  }
  return data;
}

export async function callCdnApi(action, params = {}) {
  return callOpenApi("https://cdn.aliyuncs.com/", "2018-05-10", action, params);
}

export async function callDnsApi(action, params = {}) {
  return callOpenApi("https://alidns.aliyuncs.com/", "2015-01-09", action, params);
}

const TARGET_DOMAIN = "cdn.biliskipad.bakapiano.com";
const ORIGIN_HOST = "biliskipad.bakapiano.com";
const ROOT_DOMAIN = "bakapiano.com";
const DNS_RR = "cdn.biliskipad";

function buildBaseFunctions() {
  return [
    {
      functionName: "set_req_host_header",
      functionArgs: [{ argName: "domain_name", argValue: ORIGIN_HOST }],
    },
    {
      functionName: "forward_scheme",
      functionArgs: [
        { argName: "enable", argValue: "on" },
        { argName: "scheme_origin", argValue: "https" },
        { argName: "scheme_origin_port", argValue: "443" },
      ],
    },
    {
      functionName: "gzip",
      functionArgs: [{ argName: "enable", argValue: "on" }],
    },
    {
      functionName: "brotli",
      functionArgs: [
        { argName: "enable", argValue: "on" },
        { argName: "brotli_level", argValue: "6" },
      ],
    },
    {
      functionName: "set_resp_header",
      functionArgs: [
        { argName: "key", argValue: "Access-Control-Allow-Origin" },
        { argName: "value", argValue: "*" },
        { argName: "duplicate", argValue: "off" },
      ],
    },
    {
      functionName: "set_resp_header",
      functionArgs: [
        { argName: "key", argValue: "Access-Control-Allow-Methods" },
        { argName: "value", argValue: "GET, HEAD, OPTIONS" },
        { argName: "duplicate", argValue: "off" },
      ],
    },
    {
      functionName: "path_based_ttl_set",
      functionArgs: [
        { argName: "path", argValue: "/v2/skip/" },
        { argName: "ttl", argValue: "120" },
        { argName: "weight", argValue: "90" },
      ],
    },
    {
      functionName: "path_based_ttl_set",
      functionArgs: [
        { argName: "path", argValue: "/v1/stats" },
        { argName: "ttl", argValue: "60" },
        { argName: "weight", argValue: "85" },
      ],
    },
    {
      functionName: "path_based_ttl_set",
      functionArgs: [
        { argName: "path", argValue: "/v1/badges/" },
        { argName: "ttl", argValue: "300" },
        { argName: "weight", argValue: "80" },
      ],
    },
    {
      functionName: "path_based_ttl_set",
      functionArgs: [
        { argName: "path", argValue: "/asr/" },
        { argName: "ttl", argValue: "31536000" },
        { argName: "weight", argValue: "75" },
      ],
    },
    {
      functionName: "path_based_ttl_set",
      functionArgs: [
        { argName: "path", argValue: "/models/" },
        { argName: "ttl", argValue: "31536000" },
        { argName: "weight", argValue: "70" },
      ],
    },
  ];
}

function buildHttpsFunctions() {
  return [
    {
      functionName: "https_force",
      functionArgs: [{ argName: "enable", argValue: "on" }],
    },
    {
      functionName: "https_option",
      functionArgs: [
        { argName: "http2", argValue: "on" },
        { argName: "ocsp_stapling", argValue: "on" },
      ],
    },
  ];
}

async function cmdInspect(domain = TARGET_DOMAIN) {
  const [detail, configs] = await Promise.all([
    callCdnApi("DescribeCdnDomainDetail", { DomainName: domain }),
    callCdnApi("DescribeCdnDomainConfigs", { DomainName: domain }),
  ]);
  console.log(JSON.stringify({ detail, configs }, null, 2));
}

async function cmdListDomains() {
  const res = await callCdnApi("DescribeUserDomains", { PageSize: "50" });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdListDns() {
  const res = await callDnsApi("DescribeDomainRecords", {
    DomainName: ROOT_DOMAIN,
    PageSize: "100",
  });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdRefresh(urls) {
  if (urls.length === 0) {
    throw new Error("Provide at least one URL to refresh.");
  }
  const res = await callCdnApi("RefreshObjectCaches", {
    ObjectPath: urls.join("\n"),
    ObjectType: "File",
  });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdProvisionDomain() {
  const existing = await callCdnApi("DescribeUserDomains", {
    DomainName: TARGET_DOMAIN,
    DomainSearchType: "full_match",
  });
  const domains = existing?.Domains?.PageData || [];
  if (domains.length === 0) {
    const sources = JSON.stringify([
      {
        content: ORIGIN_HOST,
        type: "domain",
        priority: "20",
        port: 443,
        weight: "15",
      },
    ]);
    await callCdnApi("AddCdnDomain", {
      DomainName: TARGET_DOMAIN,
      CdnType: "web",
      Scope: "domestic",
      Sources: sources,
    });
    console.log(`Added CDN domain: ${TARGET_DOMAIN}`);
  } else {
    console.log(`CDN domain already exists: ${TARGET_DOMAIN} (status=${domains[0].DomainStatus})`);
  }

  const detail = await callCdnApi("DescribeCdnDomainDetail", { DomainName: TARGET_DOMAIN });
  const cname = detail?.GetDomainDetailModel?.Cname;
  console.log(
    JSON.stringify(
      {
        domain: TARGET_DOMAIN,
        cname,
        status: detail?.GetDomainDetailModel?.DomainStatus,
        httpsStatus: detail?.GetDomainDetailModel?.HttpsStatus,
      },
      null,
      2,
    ),
  );
  return cname;
}

async function cmdConfigureDomain(mode = "base") {
  const functions = mode === "https" ? buildHttpsFunctions() : buildBaseFunctions();
  const res = await callCdnApi("BatchSetCdnDomainConfig", {
    DomainNames: TARGET_DOMAIN,
    Functions: JSON.stringify(functions),
  });
  console.log(JSON.stringify(res, null, 2));
}

async function cmdEnsureDns(cnameTarget) {
  let target = cnameTarget;
  if (!target) {
    const detail = await callCdnApi("DescribeCdnDomainDetail", { DomainName: TARGET_DOMAIN });
    target = detail?.GetDomainDetailModel?.Cname;
  }
  if (!target) {
    throw new Error(`Could not resolve CDN CNAME target for ${TARGET_DOMAIN}`);
  }
  const records = await callDnsApi("DescribeDomainRecords", {
    DomainName: ROOT_DOMAIN,
    RRKeyWord: DNS_RR,
    SearchMode: "EXACT",
  });
  const list = records?.DomainRecords?.Record || [];
  const existing = list.find((r) => r.RR === DNS_RR);
  if (!existing) {
    const added = await callDnsApi("AddDomainRecord", {
      DomainName: ROOT_DOMAIN,
      RR: DNS_RR,
      Type: "CNAME",
      Value: target,
      TTL: "600",
    });
    console.log(JSON.stringify({ action: "added", rr: DNS_RR, value: target, result: added }));
  } else if (existing.Type === "CNAME" && existing.Value === target) {
    console.log(
      JSON.stringify({
        action: "unchanged",
        rr: DNS_RR,
        value: target,
        recordId: existing.RecordId,
      }),
    );
  } else {
    const updated = await callDnsApi("UpdateDomainRecord", {
      RecordId: existing.RecordId,
      RR: DNS_RR,
      Type: "CNAME",
      Value: target,
      TTL: "600",
    });
    console.log(JSON.stringify({ action: "updated", rr: DNS_RR, value: target, result: updated }));
  }
}

async function cmdCall(service, action, jsonParams) {
  const params = jsonParams ? JSON.parse(jsonParams) : {};
  const result =
    service === "dns" ? await callDnsApi(action, params) : await callCdnApi(action, params);
  console.log(JSON.stringify(result, null, 2));
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  if (command === "inspect") {
    await cmdInspect(rest[0] || TARGET_DOMAIN);
  } else if (command === "list-domains") {
    await cmdListDomains();
  } else if (command === "list-dns") {
    await cmdListDns();
  } else if (command === "provision") {
    const cname = await cmdProvisionDomain();
    await cmdConfigureDomain("base");
    await cmdEnsureDns(cname);
  } else if (command === "configure") {
    await cmdConfigureDomain(rest[0] || "base");
  } else if (command === "configure-https") {
    await cmdConfigureDomain("https");
  } else if (command === "ensure-dns") {
    await cmdEnsureDns(rest[0]);
  } else if (command === "packages") {
    const res = await callCdnApi("DescribeCdnUserResourcePackage", { Status: "valid" });
    console.log(JSON.stringify(res, null, 2));
  } else if (command === "refresh") {
    await cmdRefresh(rest);
  } else if (command === "call") {
    await cmdCall(rest[0], rest[1], rest[2]);
  } else {
    console.error(
      "Usage: node scripts/cdn-ops.mjs <inspect [domain]|list-domains|list-dns|packages|provision|configure [base|https]|configure-https|ensure-dns [cname]|refresh <url...>|call <cdn|dns> <Action> [jsonParams]>",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
}
