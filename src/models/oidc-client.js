import {randomUUID} from "crypto";
import configuration from "../configuration.js";
import {
    OIDCClientCrd,
    OIDCClientId,
    OIDCClientSecretAllowedGroupsKey,
    OIDCClientSecretAllowedUsersKey,
    OIDCClientSecretAuthUriKey,
    OIDCClientSecretAvailableScopesKey,
    OIDCClientSecretClientIdKey,
    OIDCClientSecretClientOriginKey,
    OIDCClientSecretClientSecretKey,
    OIDCClientSecretClientUriKey,
    OIDCClientSecretIdpUriKey,
    OIDCClientSecretIdpDisplayNameKey,
    OIDCClientSecretGrantTypesKey,
    OIDCClientSecretIdTokenSignedResponseAlgKey,
    OIDCClientSecretName,
    OIDCClientSecretRedirectUrisKey,
    OIDCClientSecretResponseTypesKey,
    OIDCClientSecretTokenEndpointAuthMethodKey,
    OIDCClientSecretTokenUriKey,
    OIDCClientSecretUserInfoUriKey,
    OIDCClientSecretWellKnownUriKey
} from "../utils/kubernetes/kube-constants.js";
import {KubeOwnerMetadata} from "../utils/kubernetes/kube-owner-metadata.js";
import sortObject from "../utils/sort-object.js";
import {clientOrigin, clientUri} from "../utils/kubernetes/client-uri.js";
import {ClientActivityState} from './client-activity-state.js';
import {resolveIdpDisplayName} from '../utils/idp-display-name.js';

class OIDCClient {
    #clientName = null
    #clientNamespace = null
    #clientSecret = null
    #grantTypes = null
    #responseTypes = null
    #tokenEndpointAuthMethod = null
    #idTokenSignedResponseAlg = null
    #applicationType = null
    #redirectUris = null
    #ingressRef = null
    #redirectPaths = null
    #allowedGroups = null
    #allowedUsers = null
    #claimMappings = null
    #overrideIncomingScopes = null
    #availableScopes = null
    #allowedResources = null
    #availableScopesDelimiter = ','
    #instanceUri = null
    #uri = null
    #displayName = null
    #resourceVersion = null
    #uid = null
    #pkce = true
    #allowedCORSOrigins = null
    #secretMetadata = null
    #secretRefreshJobSpec = null
    #displayOrder = 0
    #icon = null
    #links = null
    #disabled = false
    #activityState = null

    constructor() {
    }

    toRedis() {
        return {
            client_id: this.getClientId(),
            client_name: this.#clientName,
            clientNamespace: this.#clientNamespace,
            // A public client has none. #clientSecret is null until a Secret is
            // read, and oidc-provider rejects a client_secret that is not a string.
            client_secret: this.usesClientSecret() ? this.#clientSecret : undefined,
            grant_types: this.#grantTypes,
            token_endpoint_auth_method: this.#tokenEndpointAuthMethod,
            id_token_signed_response_alg: this.#idTokenSignedResponseAlg,
            application_type: this.#applicationType,
            response_types: this.#responseTypes,
            redirect_uris: this.#redirectUris,
            allowedGroups: this.#allowedGroups, // camel case because it's a custom metadata
            allowedUsers: this.#allowedUsers,
            claimMappings: this.#claimMappings,
            availableScopes: this.#availableScopes,
            allowedResources: this.#allowedResources,
            instanceUri: this.#instanceUri,
            uri: this.#uri,
            displayName: this.#displayName,
            pkce: this.#pkce,
            overrideIncomingScopes: this.#overrideIncomingScopes,
            allowedCORSOrigins: this.#allowedCORSOrigins,
            displayOrder: this.#displayOrder,
            icon: this.#icon ?? undefined,
            links: this.#links ?? undefined,
            description: this.#activityState.description,
            kind: OIDCClientCrd,
        }
    }

    fromIncomingClient(incomingClient) {
        this.#clientName = incomingClient.metadata.name
        this.#clientNamespace = incomingClient.metadata.namespace
        this.#grantTypes = incomingClient.spec.grantTypes
        this.#responseTypes = incomingClient.spec.responseTypes
        this.#tokenEndpointAuthMethod = incomingClient.spec.tokenEndpointAuthMethod || configuration.clientDefaults.token_endpoint_auth_method
        this.#idTokenSignedResponseAlg = incomingClient.spec.idTokenSignedResponseAlg || configuration.clientDefaults.id_token_signed_response_alg
        this.#applicationType = incomingClient.spec.applicationType || configuration.clientDefaults.application_type
        // Absent when the client takes its host from an Ingress; the operator
        // resolves it before anything reads it.
        this.#redirectUris = incomingClient.spec.redirectUris ?? []
        this.#ingressRef = incomingClient.spec.ingressRef ?? null
        this.#redirectPaths = incomingClient.spec.redirectPaths ?? []
        this.#allowedGroups = incomingClient.spec.allowedGroups || []
        this.#allowedUsers = incomingClient.spec.allowedUsers || []
        this.#claimMappings = incomingClient.spec.claimMappings ?? {}
        this.#overrideIncomingScopes = incomingClient.spec.overrideIncomingScopes
        this.#availableScopes = incomingClient.spec.availableScopes
        // null = unset, which is not the same as an empty list (no resources).
        this.#allowedResources = incomingClient.spec.allowedResources ?? null
        // OAuth2 scope strings are space-delimited, but the generated secret
        // historically used a comma; the CR can pick what its consumer expects.
        this.#availableScopesDelimiter = incomingClient.spec.availableScopesDelimiter ?? ','
        this.#instanceUri = process.env.ISSUER_URL
        this.#uri = incomingClient.spec.uri
        this.#displayName = incomingClient.spec.displayName
        this.#resourceVersion = incomingClient.metadata.resourceVersion
        this.#uid = incomingClient.metadata.uid
        this.#pkce = incomingClient.spec.pkce ?? true
        this.#secretMetadata = incomingClient.spec?.secretMetadata ?? {}
        this.#secretRefreshJobSpec = incomingClient.spec?.secretRefreshJobSpec ?? null // TODO: validate
        this.#allowedCORSOrigins = incomingClient.spec?.allowedCORSOrigins
        this.#displayOrder = incomingClient.spec?.displayOrder ?? 0
        this.#icon = incomingClient.spec?.icon ?? null
        this.#links = incomingClient.spec?.links ?? null
        this.#disabled = incomingClient.spec?.disabled === true
        this.#activityState = new ClientActivityState(incomingClient)
        return this
    }

    toClientSecret(provider) {
        const data = {
            [OIDCClientSecretClientIdKey]: this.getClientId(),
            [OIDCClientSecretGrantTypesKey]: this.#grantTypes.join(','),
            [OIDCClientSecretResponseTypesKey]: this.#responseTypes.join(','),
            [OIDCClientSecretTokenEndpointAuthMethodKey]: this.#tokenEndpointAuthMethod,
            [OIDCClientSecretIdTokenSignedResponseAlgKey]: this.#idTokenSignedResponseAlg,
            [OIDCClientSecretRedirectUrisKey]: this.#redirectUris.join(','),
            [OIDCClientSecretClientUriKey]: clientUri(this.#uri),
            [OIDCClientSecretClientOriginKey]: clientOrigin(this.#uri),
            [OIDCClientSecretIdpUriKey]: this.#instanceUri,
            [OIDCClientSecretIdpDisplayNameKey]: resolveIdpDisplayName(),
            [OIDCClientSecretWellKnownUriKey]: new URL('.well-known/openid-configuration', this.#instanceUri).href,
            [OIDCClientSecretAvailableScopesKey]: this.#availableScopes.join(this.#availableScopesDelimiter),
            [OIDCClientSecretAuthUriKey]: provider.urlFor('authorization'),
            [OIDCClientSecretTokenUriKey]: provider.urlFor('token'),
            [OIDCClientSecretUserInfoUriKey]: provider.urlFor('userinfo'),
            [OIDCClientSecretAllowedGroupsKey]: this.#allowedGroups.join(','),
            [OIDCClientSecretAllowedUsersKey]: this.#allowedUsers.join(','),
        }
        if (this.usesClientSecret()) {
            data[OIDCClientSecretClientSecretKey] = this.#clientSecret
        }
        return sortObject(data)
    }

    toClientSecretMetadata() {
        return {
            ownerReferences: [
                new KubeOwnerMetadata(
                    OIDCClientCrd,
                    this.#clientName,
                    this.#uid
                )
            ],
            ...this.#secretMetadata
        }
    }

    getIngressRef() {
        return this.#ingressRef
    }

    getRedirectPaths() {
        return this.#redirectPaths
    }

    getRedirectUris() {
        return this.#redirectUris
    }

    getUri() {
        return this.#uri
    }

    // The result of resolving spec.ingressRef against the Ingress host. Applied
    // in memory only: writing it into spec would make the operator fight
    // whatever wrote the resource, which for a hand-written client is Git.
    setResolvedIngress({uri, redirectUris}) {
        this.#uri = uri
        this.#redirectUris = redirectUris
        return this
    }

    getClaimMappings() {
        return this.#claimMappings
    }

    getConditions() {
        return this.#activityState.conditions
    }

    setConditions(conditions) {
        this.#activityState.conditions = conditions
        return this
    }

    hasSecret() {
        return !!this.#clientSecret
    }

    generateSecret() {
        this.#clientSecret = randomUUID()
        return this
    }

    setSecret(secret) {
        this.#clientSecret = secret
        return this
    }

    // A public client (tokenEndpointAuthMethod: none) authenticates with PKCE
    // alone, so its application gets no secret it could present by mistake.
    usesClientSecret() {
        return this.#tokenEndpointAuthMethod !== 'none'
    }

    getSecretName() {
        return OIDCClientSecretName(this.#clientName)
    }

    getClientId() {
        return OIDCClientId(this.#clientNamespace, this.#clientName)
    }

    getKind() {
        return OIDCClientCrd
    }

    getInstance() {
        return this.#activityState.status.instance
    }

    getClientName() {
        return this.#clientName
    }

    getClientNamespace() {
        return this.#clientNamespace
    }

    getResourceVersion() {
        return this.#resourceVersion
    }

    isDisabled() {
        return this.#disabled
    }

    getLastUsedAt() {
        return this.#activityState.lastUsedAt
    }

    setLastUsedAt(lastUsedAt) {
        this.#activityState.lastUsedAt = lastUsedAt
        return this
    }

    getIntendedStatus() {
        const status = this.#activityState.getIntendedStatus()
        if (!this.#ingressRef?.name) {
            return status
        }
        // What the reference resolved to, reported rather than written into
        // spec — the only place an operator gets to say what it derived.
        return {
            ...status,
            resolvedUri: this.#uri ?? null,
            resolvedRedirectUris: this.#redirectUris ?? [],
        }
    }

    updateActivityCondition(now, inactiveAfterDays) {
        this.#activityState.updateActivityCondition(now, inactiveAfterDays)
        return this
    }

    updateReadyCondition(ready, reason, message, now) {
        return this.#activityState.updateReadyCondition(ready, reason, message, now)
    }

    getMetadata() {
        return new KubeOwnerMetadata(
            OIDCClientCrd,
            this.#clientName,
            this.#uid
        )
    }

    getReconcileFingerprint() {
        return this.#activityState.getReconcileFingerprint()
    }

    // Build the secret-refresh Job from the user-supplied JobSpec. Using a Job
    // (instead of a bare Pod) gets Kubernetes scheduler retries and a
    // kube_job_failed metric for alerting; labels make alert rules specific and
    // the ownerReference garbage-collects the Job with its OIDCClient (#70).
    getSecretRefreshJob() {
        const jobSpec = this.#secretRefreshJobSpec
        if (!jobSpec) {
            return undefined
        }
        // Jobs require restartPolicy Never|OnFailure on the pod template.
        jobSpec.template = jobSpec.template || {}
        jobSpec.template.spec = jobSpec.template.spec || {}
        jobSpec.template.spec.restartPolicy = jobSpec.template.spec.restartPolicy || 'OnFailure'
        // Reap finished refresh Jobs instead of letting them pile up across
        // rotations (they're owner-referenced to the client, so only the
        // client's deletion would otherwise clean them). Overridable per client.
        jobSpec.ttlSecondsAfterFinished = jobSpec.ttlSecondsAfterFinished ?? 3600
        return {
            apiVersion: 'batch/v1',
            kind: 'Job',
            metadata: {
                name: `${this.getClientName()}-secret-refresh-${this.getResourceVersion()}`,
                ownerReferences: [
                    new KubeOwnerMetadata(OIDCClientCrd, this.getClientName(), this.#uid)
                ],
                labels: {
                    'app.kubernetes.io/managed-by': 'passmower',
                    'app.kubernetes.io/component': 'secret-refresh',
                    'codemowers.cloud/oidc-client': this.getClientName(),
                },
            },
            spec: jobSpec,
        }
    }
}

export default OIDCClient
