#!/usr/bin/env python3
"""Check pinned, reviewed 121 evidence reader via conservative AST fingerprints.

This is a release identity gate, not proof that arbitrary matching dependencies are safe.
A reviewed change to any pinned module requires updating these fingerprints and tests.
"""
from __future__ import annotations

import ast
import hashlib
import os
import pathlib
import signal
import sys

GIFT_ENTITLEMENT_MODULE = 'services/billing_admin_entitlement_service.py'
MESH_DISPATCHER_MODULE = 'services/agent_mesh_dispatcher.py'

# Reviewed with dual-approval, evidence provenance and provider-change regression tests.
EXPECTED_MODULES = {
    GIFT_ENTITLEMENT_MODULE: 'fca453b1c7b464072388f405cf11e990ae4afa4697b539ed44101665ff10675f',
    'services/billing_reservation_reconciliation_service.py': 'ea7d3a4b24122b6833739278006d18d520390d5784a5e402c86f84b1edb0f226',
    'services/billing_ledger_service.py': 'd4fb310a97cdc5bd394b6a464f7e347776dd7f7dc9e3ff4ab918ecf628d92a7a',
    'services/billing_metered_call.py': 'e188b657c8e9e90bfe3c5baab504cc3e1fa0f3265847f8f20c3f5712c7c243a3',
    'services/enterprise_agent_team_runtime_service.py': 'f7d86d5c1de83d96a06677eab59eb72aecee3b72f3b35fad9fff8f10915a135f',
    'services/enterprise_agent_team_dispatcher.py': 'e90afbf0bf7b0c00f9d9bae6c2e6273de013d59a943e488e6c89dea1fe4bc66e',
    'services/enterprise_assistant_billing_group.py': 'f67915278451a3bd4658c85fed9dd1e8c6a8fe8bf3cab43e67f43a3213288093',
    'services/rbac_service.py': '6e81c15b515e6725420fcc4538b8ffee46f4e8973c6768cb54fee89d5beafd5d',
    'models/billing_ledger.py': '9a6f515ae2f19e85c011e940059597a0b270c82ea86513526fdcfd24c0a8666a',
    'models/user.py': '86de7d8a3378b24087fc0362f71c1b56516a30e4e32ad1da936c88c56bceee64',
    'api/v1/billing.py': '2348f600c2dc7043d22b1b47be0d1fcbb17d12f28fd9c958e9ada9ad23c908eb',
    'api/v1/enterprise_agent_teams.py': 'aba2c8249e26b29768c30859c218dbf16e054194191b278c5911e0bc9b68ede3',
    'api/__init__.py': '6d8c77ee328e0192028cac8bd9c5efa1eb9049218453196973a6732b35aa73bc',
    'core/dependencies.py': 'e3b3ce8243edcaefb28b7c859992541523cce45b064dcfa9d1bb496018f7f107',
    'core/security.py': '4cb6ad192bb5f4a3d0633da8a6cedc64ef3a745ffce7df0a369cd0abe9bbcde9',
    'core/super_admin.py': '5acabc74bd3119c3dec2fcc8023088ad473cd75ee0d0f7d5504dff2f355e0b55',
    'schemas/common.py': 'c61d1d397875b379159ca6418cf2ac3a52acccf52c16bea6aa78de99d993509e',
    'main.py': '612fad8af9e9531e335e373960b7067d1ea559725be85dab9368653d9ff90e42',
    'core/error_handlers.py': '772b02866283691617cee1748227af6eef6abbd69188fc50cb89caf1c0efb930',
    'core/uvicorn_log_filter.py': 'de73f5eafc59e05b3968f67c08082f708ced0d32410f4be7b35e84c75350bcb7',
    'services/enterprise_assistant_runtime_service.py': '5f55251dae0c1adf7ad66fece72f3e72066fdbc14ebd761afe8f51cf8fb9a5e4',
    'services/billing_search_fetch_service.py': 'cc9d988b86578c4c4ae6a0ff119349fc9ca0ca3d761154b5ad6f3fa4a1065e8d',
    'services/billing_rate_catalog_service.py': '56b122e417386721f1319965fbbd31dbad0de5a836bf3ab3d0abfbbb2c0112c2',
    'services/enterprise_org_service.py': '7e7e62db935b6e71d5d0efa319b0746ce0f282d18e2d50399e7799e09ad9162e',
    'services/enterprise_chat_service.py': '6fca6402e731ecead8622658de5afe48b79ccf475ce02d8b0cf8ef2d1bcd6fe8',
    'core/database.py': 'b27fd309796dfe2304bdc7ad6f74fe6de196623981fd858a8f5c327cdf8680df',
    'models/enterprise_agent_team.py': 'b717368e56e5f1e0a6060063fbef51a2b910ea17f1993d33d78aaa979479cd83',
    'models/enterprise_assistant_runtime.py': '2f2b8f7c30d0b73a76d18aea8690664e3d8ffb41988be091093104ecc56d346d',
    'models/enterprise_chat.py': '017d9e0892501393489c59c727f8f2486f6c5c56824e8a0bc441bf7cc5af6e61',
    'models/enterprise_org.py': 'fece3e307c381f95758a97b570e39ec4736e56120542e09e2dd0ea1d2478ad3f',
    'services/billing_runtime_gate.py': '3c500c42843c36b31b74983a3cae6c1b862c9ac7f8f20a33d5866a5c45beee13',
    'models/rbac.py': 'f6e6b5a9eb36e70236c051677adfdda4eda2e9cd6d2b63bd89a4dfabb525b699',
}

# Accept only the production baseline and reviewed platform-cost gate revisions.
# This keeps a 4.1.55 rollback image compatible while refusing mixed or
# unreviewed billing gate code.
# The 4.1.67 platform-admin gift implementation is reviewed as a pinned
# set of billing readers/writers. Keep baseline digests for rollback images.
REVIEWED_MODULE_PROFILES = {
    # 4.10.7 production baseline plus the reviewed device-memory release.
    # The release only extends account-device authorization and AutoLoop
    # registration; the billing reader ABI itself is unchanged.
    'api/__init__.py': {
        EXPECTED_MODULES['api/__init__.py'],
        '1eef56e083ab7fa1bc180d6e409832a8e440d69e6204fb9871be2c6e72594001',
        'a0ba0082e2ea95886f3c6d1bdd09b8c3b565c95ee0d90917965f268327a9207c',
        # 4.10.88: 只新增 coding_agent 路由注册（编程智能体 v1）；计费读取器未变。
        '53055f043c3b1deba5f3d7a7421973b8bb3e9bb2c1bd48d3bef9122b7b7ee158',
    },
    'core/dependencies.py': {
        EXPECTED_MODULES['core/dependencies.py'],
        '30f267dbcd92820c025ce85deb44a5067ad8f5070dbd6f0acac31ddd5f63b160',
    },
    'services/billing_ledger_service.py': {
        EXPECTED_MODULES['services/billing_ledger_service.py'],
        'c60bcf9c115934242833bd64572aeabea6a6249957db1bfeda2b6e06b3b1a0c7',
    },
    'services/billing_metered_call.py': {
        EXPECTED_MODULES['services/billing_metered_call.py'],
        '00e4a2e9376cd2ad5490dd9ea1ea8eaaac4cf1619bb7afa680ca8649585ed1a3',
    },
    'models/billing_ledger.py': {
        EXPECTED_MODULES['models/billing_ledger.py'],
        'a9cacaf3d68596a469d08e6074b07a15a4835aa964734ae6a978d7ebb5b74949',
    },
    'api/v1/billing.py': {
        EXPECTED_MODULES['api/v1/billing.py'],
        '7c8c7afb0cf93ca62265175bfcedeaf7d45e7c766f6e5423fcc7d3ecbea9f01d',
    },
    'services/enterprise_org_service.py': {
        EXPECTED_MODULES['services/enterprise_org_service.py'],
        '757ea5ceb181e4ee6735521554ae8be8e74ee57c3b8636f34e0367f297b57694',
    },
    'models/enterprise_org.py': {
        EXPECTED_MODULES['models/enterprise_org.py'],
        'fba17ac94d5f06de5ef15bb9ab4e28570fd200c8fd07dd09d65de1632b8690eb',
    },
    'services/billing_runtime_gate.py': {
        EXPECTED_MODULES['services/billing_runtime_gate.py'],
        'dca4a319ec20b8628bb20d088bcb167ce14d99e94ddabb416afbed1906f9d16a',
        'a137a20730865a1805351d9c5aa0bc3889c4bbcd73e55d61481f971423615581',
        '9f1380e51b58d66b9b5dfa3d02790ce8cb29c0f85e666525b04532e455678a5b',
    },
}

# The 4.1.53 image and the new logging candidate are reviewed as whole
# combinations. In particular, an old entry point cannot authorize a mixed
# new handler/hook, and the hook must be absent for the old image.
REVIEWED_ENTRY_PROFILES = {
    (
        '0debff8636df3f2fb8759dd1ebd8cf6145e3abfb4cddd252782a383715e02c5d',
        '33e6b79d3e605b840564af8e26da07b16e2246506df5cd65476ad96d0b3c711c',
        None,
    ),
    (
        EXPECTED_MODULES['main.py'],
        EXPECTED_MODULES['core/error_handlers.py'],
        EXPECTED_MODULES['core/uvicorn_log_filter.py'],
    ),
}
ENTRY_MODULES = ('main.py', 'core/error_handlers.py', 'core/uvicorn_log_filter.py')

# The personal gift scope changes the four caller, pricing, and settlement modules
# as one unit. Accept the previous profiles and reject any partial upgrade.
REVIEWED_SPONSORED_SCOPE_PROFILE = {
    'services/agent_response_billing_service.py': '263c6f69c8b8bd8db0250aae4b125478b2410dd2b82075f3f9966af4e66cc87b',
    'services/billing_ledger_service.py': '7cc2fc0fd018b464aad74542e5b39d820912a8a608104ffafa0fbcfc95118e8a',
    'services/billing_rate_catalog_service.py': 'eab3e76f93db952794378830477f6af1866da93de69aa1d2d334ac493ba9a2e1',
    'services/billing_runtime_gate.py': '8a232c650b6ab06dc8d5aa7cac66469189807202b588308e6f5d1c2e14568e18',
}

# The runtime, timed dispatcher, and cross-replica slot guard share the send fence.
REVIEWED_BOUNDED_ENTERPRISE_PROFILE = {
    'services/enterprise_agent_team_runtime_service.py': 'bbdddf6ede09d1ae8c899febf18cd7ae986b525f80796df4f70701bf83714daf',
    'services/enterprise_agent_team_dispatcher.py': '98afb8ddedf2433885cca347f3e70024fc746cf0fa7ba91659ba93b4f6c74e70',
    'services/enterprise_agent_team_worker_slots.py': '430daafa47cf9296e3e26d5afc8bcde84340035669f6bc70456f3b28a1622921',
}

# The projected gift allocation and its reconciliation caller must ship together.
REVIEWED_GIFT_RECONCILIATION_PROFILE = {
    GIFT_ENTITLEMENT_MODULE: '09b4025a2346845b54c6ce6158b67b30cf3b9d7477ede02ac4b0a8019ee0c140',
    'services/billing_reservation_reconciliation_service.py': '1bbf8051402254b58a7f9c15c199a4e7003b2378eba22a6bf43ce67759649f67',
}
# Reviewed rollback images before 4.1.67 did not have the gift module.
PRE_ENTITLEMENT_MODULES = (
    'api/v1/billing.py',
    'services/billing_ledger_service.py',
    'services/billing_metered_call.py',
)

# Wallet debit issuance, evidence reads, and scheduler must ship as one profile.
REVIEWED_WALLET_SUBSCRIPTION_PROFILE = {
    'api/v1/billing.py': 'd8b1a686c200647be827eeb0b8bbfee4dd4831d3d1283466913d2b9c9d972105',
    # 4.10.8 registers account_device in the explicit model registry so Alembic
    # metadata includes the device-memory table; billing readers are unchanged.
    'models/__init__.py': '71232c0fd9f8d4dce389095fa1c079eac50a8ef3f7e0f9cf4c8619e1205b699c',
    'models/billing_wallet_subscription.py': '5f89030e4b7b927373049b30524ad89df443e6b663492db18d7c4520071b6fed',
    'services/billing_admin_wallet_service.py': '0407d3aaa40a71ff26a1c5e02dce1505b509c8db1003d8646d1e9751514c029d',
    'services/billing_checkout_service.py': 'ec9dab3bd2f0a65d6f69b279c6aecd91ac9c4e1978769c91e98bed9b5b395ae2',
    'services/billing_entitlement_service.py': '3f694ba77546b708bfc140cbb13b7ea33b8d4f0c6e08e244896e4491f912885f',
    'services/billing_ledger_service.py': '93ba90d95ede61250a877a2ef7b0e48bd2d78de4981baf32a9c69edb86ff29e0',
    'services/billing_products.py': '3166308c3dbe56dd2040adf67676492f869e8196005646b360ae21214c08976a',
    'services/billing_subscription_runtime.py': 'c4181285b55f49c7aaee750b3c6b3cbd506b752425929458f4aca72b0a165445',
    'services/billing_wallet_subscription_service.py': 'd3f98db7cecb157d06fc20d53df6526796b78240dbc8d75214499b02e9502a33',
}
WALLET_ONLY_MODULES = (
    'models/billing_wallet_subscription.py',
    'services/billing_admin_wallet_service.py',
    'services/billing_wallet_subscription_service.py',
)
WALLET_LEDGER_MODULE = 'services/billing_ledger_service.py'

REVIEWED_TRANSITION_PROFILES = (
    REVIEWED_SPONSORED_SCOPE_PROFILE,
    REVIEWED_BOUNDED_ENTERPRISE_PROFILE,
    REVIEWED_GIFT_RECONCILIATION_PROFILE,
    REVIEWED_WALLET_SUBSCRIPTION_PROFILE,
)


# Wallet purchases and refunds, legacy gifting, and enterprise projection
# share billing and dispatch dependencies. Accept these changes as one ABI.
WALLET_REFUND_ONLY_MODULES = (
    'services/billing_wallet_refund_service.py',
    'services/enterprise_agent_team_dependency_projection.py',
)
WALLET_REFUND_CHANGED_MODULES = {
    'api/v1/billing.py': '362c65cec56c089142207194a099038c22013af99e9366b4f172e85f60424258',
    MESH_DISPATCHER_MODULE: '2e93a8ca2574d46ea1a32ee6523e99ebf4c8348104b27453efe1f510bb83f7b9',
    'services/billing_admin_entitlement_service.py': '8b19fe009a991e809815ea5390d4fe2fde280dd3c27b83aec3d6815e1b6e69f4',
    'services/billing_checkout_service.py': '8c3d70c4adf16dcbd3a42b52a2318d3c1890bfe2b038c925952a63a8ccaab049',
    'services/billing_ledger_service.py': '51985c913f3270d6dd138dca23d75fc01a392a03d0ba336c4c51ad1b8a0d77f9',
    'services/billing_refund_reviewer_service.py': 'c74910465d5be7900e3d5e315ba99cefd9ffc2a6efff61cd2e83d675acd72255',
    'services/billing_wallet_refund_service.py': '44b6e87a88a02bf6d299251cdbfde36ec1db9ab1af046e970df3bccc486ff805',
    'services/billing_wallet_subscription_service.py': '5bb68901ef477cdf2ceed3a573804c267cd8f0bec381c0410611e431b2117ddb',
    'services/enterprise_agent_team_dependency_projection.py': '00408bfb8267f2dd37807faba5e17a790433b15cdfc1069bdad32c3c5866dfad',
    'services/enterprise_agent_team_dispatcher.py': '84f09ccf75256c920f2e85828fa6daddadf4e05765b5cbcc7483c982ee31e2c9',
    'services/enterprise_agent_team_runtime_service.py': '0d58491d49cda077aadd873a1e946722f857cff66153d72018953448666c02b4',
}
REVIEWED_WALLET_REFUND_PROFILE = {
    **REVIEWED_SPONSORED_SCOPE_PROFILE,
    **REVIEWED_BOUNDED_ENTERPRISE_PROFILE,
    **REVIEWED_GIFT_RECONCILIATION_PROFILE,
    **REVIEWED_WALLET_SUBSCRIPTION_PROFILE,
    **WALLET_REFUND_CHANGED_MODULES,
    'services/enterprise_assistant_billing_group.py': EXPECTED_MODULES['services/enterprise_assistant_billing_group.py'],
    'services/enterprise_assistant_runtime_service.py': EXPECTED_MODULES['services/enterprise_assistant_runtime_service.py'],
    'api/v1/enterprise_chat.py': 'e8ac94aad3a6da0603e6a6c716ef44af66ebfeced5b26faebc9ae6cf1feebddd',
    'services/enterprise_assistant_service.py': 'f6b4704c0070cd95229d69cc4efb50da1a88f88948ab2e5fcdf0725386c2a8a5',
}

# The 4.3.4 text-only entry, model admission, attribution and send fence
# must replace all five reviewed 4.3.3 dependencies together.
ENTERPRISE_PAID_TEXT_CHANGED_MODULES = {
    'api/v1/enterprise_chat.py': 'edeeef875ed1ef7259bd90763bedb11212ca85d364dd8f5d0657736aaac684eb',
    'services/billing_runtime_gate.py': '8e807efd01b7981e901d70c9f433430dd83423fae1fa3e9faaa47c170d84e69a',
    'services/enterprise_assistant_billing_group.py': '6950fa83ef3fd1ab6cb404746c704665afc7234ce0670e7386095a2703fc5b46',
    'services/enterprise_assistant_runtime_service.py': '45c3277176b9bcae1e215f22b79f558abbf495acef7704f62540a9e00709c901',
    'services/enterprise_assistant_service.py': '6bce46b5deca1d0121933a8c30a9fe94466d7c8818d1c06e24fb3b7bc823804c',
}
REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE = {
    **REVIEWED_WALLET_REFUND_PROFILE,
    **ENTERPRISE_PAID_TEXT_CHANGED_MODULES,
}
REVIEWED_WALLET_REFUND_GENERATIONS = (
    REVIEWED_WALLET_REFUND_PROFILE,
    REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE,
)


# The new organization response and invitation checks share the verified
# period reader; only accept the reviewed 4.3.7 combination.
ENTERPRISE_RENEWAL_CHANGED_MODULES = {
    'api/v1/billing.py': '3e02ae9fb77b61a4f1d6578669c7b4f67e288c278d49c0a84dad8584145d1d81',
    'api/v1/enterprise_org.py': '120d665ef1f067f2fa5996b2436cd52c3a946181eddb319deec0796a51d52251',
    'services/billing_checkout_service.py': '47cc05abc9dd7f5192bd5d70bef31f2e22f18102eebba04e1e72c7a31c943ba0',
    'services/enterprise_org_service.py': 'bad4e82345c8d1c64d2866910493fc21172bbcde09c43fc6dd9eb9701410e042',
}
REVIEWED_ENTERPRISE_RENEWAL_PROFILE = {
    **REVIEWED_ENTERPRISE_PAID_TEXT_PROFILE,
    **ENTERPRISE_RENEWAL_CHANGED_MODULES,
}


# The 4.3.8 API adds a read-only, scoped view over historical billing records.
REVIEWED_ENTERPRISE_HISTORY_PROFILE = {
    **REVIEWED_ENTERPRISE_RENEWAL_PROFILE,
    'api/v1/billing.py': '7e33592bc49ce50f8ece95dbb1b0ffc8c7e487e133296b3b07a49869e9cc471a',
}
REVIEWED_PERSONAL_ENTERPRISE_RECEIPT_PROFILE = {
    **REVIEWED_ENTERPRISE_HISTORY_PROFILE,
    'api/v1/billing.py': '69d66089d556db00dba116f2ec1cf24af1b58341f7c98f1823c9ee79018fe058',
}
REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_MODULES = {
    'api/v1/billing.py': '5c4a2e48606b4fb7d018bb81461076dd7ac554ca0563610d59a7b48b8af7e50a',
    'services/billing_wallet_subscription_service.py': 'd8cefb0fbfb13de4fbeaefb5595c13eda36f10be38623e33ae82f38672d7e6db',
}
REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_PROFILE = {
    **REVIEWED_PERSONAL_ENTERPRISE_RECEIPT_PROFILE,
    **REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_MODULES,
}
REVIEWED_ENTERPRISE_HISTORY_REFRESH_PROFILE = {
    **REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_PROFILE,
    'api/v1/billing.py': '4ef1bd512f803bb461a36e3d9f80c62279faaf7ac8b4ca0cadda7f51dd653e7b',
}
# The approved rate list adds scoped read-only candidates for cancellation.
REVIEWED_FEE_CANCELLATION_LIST_PROFILE = {
    **REVIEWED_ENTERPRISE_HISTORY_REFRESH_PROFILE,
    'api/v1/billing.py': '59b878b8c77474822929cb201441b66dcae1038f835817736b95b088c02b1659',
}
# The enterprise mention receipt extends scoped reads in the API and its runtime together.
REVIEWED_ENTERPRISE_MENTION_RECEIPT_PROFILE = {
    **REVIEWED_FEE_CANCELLATION_LIST_PROFILE,
    'api/v1/enterprise_chat.py': '02f3b9406ade54242c79d70acda07e56abb4cf37d53555c59e3695aceb904163',
    'services/enterprise_assistant_runtime_service.py': '6269ed730744f9a4c92a523aaff778a2bd88a0c6b5da7181c686ea9b3e697237',
}
# The renewal attempt reader and its storage model must ship together.
REVIEWED_WALLET_RENEWAL_ATTEMPT_PROFILE = {
    **REVIEWED_ENTERPRISE_MENTION_RECEIPT_PROFILE,
    'models/billing_wallet_subscription.py': 'b16e1ed109b9c50104a3059b04703cab4fd66bfd49ea5afb5cdb7b26a05d7f6a',
    'services/billing_wallet_subscription_service.py': '250cdf74897c0dff4db1ea2bb6f4d5f043b346ca911ef46b55e34da83fcc673f',
}
# Credit grant history extends the authorized read surface of the billing API.
REVIEWED_WALLET_GRANTS_PROFILE = {
    **REVIEWED_WALLET_RENEWAL_ATTEMPT_PROFILE,
    'api/v1/billing.py': '4dd57a8e5fdf19c2956f608e024ff54fb04d6b99e775b5ae1e6dc2dff0fc43d1',
}
# Paginated wallet order history and decimal-string receipts extend billing reads.
REVIEWED_WALLET_ORDER_HISTORY_PROFILE = {
    **REVIEWED_WALLET_GRANTS_PROFILE,
    'api/v1/billing.py': '7ebeb5a30a1cffa78dc38684721f827a7704bdd9f5ed9156b168daf4e59a6075',
}
# Reconciliation decisions bind the proposal ID across the HTTP and transaction layers.
REVIEWED_RECONCILIATION_PROPOSAL_PROFILE = {
    **REVIEWED_WALLET_ORDER_HISTORY_PROFILE,
    'api/v1/billing.py': '12101dc243d6d5b5eb9b36f7309d7c1afe3c1a174057d3d3a6fe775aa7b8b77e',
    'services/billing_reservation_reconciliation_service.py': 'd3d00e876cb6c7f003ed37d959be80796668468f10ac082646f0c65add8cf6aa',
}
# The ordinary static verification branch uses the existing temporary-agent runtime.
# Bind its dispatcher to this release's complete billing profile.
REVIEWED_STATIC_VERIFIER_PROFILE = {
    **REVIEWED_RECONCILIATION_PROPOSAL_PROFILE,
    MESH_DISPATCHER_MODULE: '781fc7c388ce58ad46b8b7f7bcefa7e04e14c46986af3f89708ed1fbe8533fe8',
}
# The generic verifier routing refinement separates non-site verify_results from site execution.
REVIEWED_GENERIC_VERIFIER_PROFILE = {
    **REVIEWED_STATIC_VERIFIER_PROFILE,
    MESH_DISPATCHER_MODULE: '2a0212a2294cac167d14ffeb9609035004507665c56d26c2058996552fb9d799',
}
# Unique super_admin direct rate-catalog approval updates billing.py and billing_rate_catalog_service.py together.
REVIEWED_SUPER_ADMIN_RATE_APPROVAL_PROFILE = {
    **REVIEWED_GENERIC_VERIFIER_PROFILE,
    'api/v1/billing.py': '4363e46710861c020f3a6bfae59d255abc4273faf598d9a7452756c867ca55ef',
    'services/billing_rate_catalog_service.py': '30ea598228e95a407c7ab66f2f5baf981015b5a0adcf52e6a57b010fbe37075e',
}
# 4.10.37 registers butler_council in the explicit model registry; billing readers are unchanged.
REVIEWED_BUTLER_COUNCIL_PROFILE = {
    **REVIEWED_SUPER_ADMIN_RATE_APPROVAL_PROFILE,
    'models/__init__.py': '3f9fe39ef83fc9f3b00cd6b36cec2b4a498908ed99da2b93f8fc0a5fe91271dd',
}
# 4.10.60 fills missing code_reviewer issue titles so team verification can accept findings.
# Only agent_mesh_dispatcher.py changed; billing readers/writers are untouched.
REVIEWED_TEAM_FINDING_TITLES_PROFILE = {
    **REVIEWED_BUTLER_COUNCIL_PROFILE,
    MESH_DISPATCHER_MODULE: '686c82bef8dbb8e6c3bc47c5c4df9177d8a0b8500c163ad7dd82f7c1fa6c1141',
}
# 4.10.66 adds the native admin wallet top-up receipt lookup (GET .../wallet-topups/{id}/receipt).
# Only api/v1/billing.py changed; billing readers/writers and the ledger are untouched.
REVIEWED_WALLET_TOPUP_RECEIPT_PROFILE = {
    **REVIEWED_TEAM_FINDING_TITLES_PROFILE,
    'api/v1/billing.py': '1d050f5009e2bf1568aa80e742b8f230c383d1cce6528c2ddab853e44f53efc5',
}
REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS = (
    REVIEWED_ENTERPRISE_RENEWAL_PROFILE,
    REVIEWED_ENTERPRISE_HISTORY_PROFILE,
    REVIEWED_PERSONAL_ENTERPRISE_RECEIPT_PROFILE,
    REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_PROFILE,
    REVIEWED_ENTERPRISE_HISTORY_REFRESH_PROFILE,
    REVIEWED_FEE_CANCELLATION_LIST_PROFILE,
    REVIEWED_ENTERPRISE_MENTION_RECEIPT_PROFILE,
    REVIEWED_WALLET_RENEWAL_ATTEMPT_PROFILE,
    REVIEWED_WALLET_GRANTS_PROFILE,
    REVIEWED_WALLET_ORDER_HISTORY_PROFILE,
    REVIEWED_RECONCILIATION_PROPOSAL_PROFILE,
    REVIEWED_STATIC_VERIFIER_PROFILE,
    REVIEWED_GENERIC_VERIFIER_PROFILE,
    REVIEWED_SUPER_ADMIN_RATE_APPROVAL_PROFILE,
    REVIEWED_BUTLER_COUNCIL_PROFILE,
    REVIEWED_TEAM_FINDING_TITLES_PROFILE,
    REVIEWED_WALLET_TOPUP_RECEIPT_PROFILE,
)


def _renewal_profile_present(digests: dict[str, str]) -> bool:
    return (digests.get(MESH_DISPATCHER_MODULE) in {
                REVIEWED_STATIC_VERIFIER_PROFILE[MESH_DISPATCHER_MODULE],
                REVIEWED_GENERIC_VERIFIER_PROFILE[MESH_DISPATCHER_MODULE],
                REVIEWED_TEAM_FINDING_TITLES_PROFILE[MESH_DISPATCHER_MODULE],
            }
            or digests.get('services/billing_rate_catalog_service.py')
               == REVIEWED_SUPER_ADMIN_RATE_APPROVAL_PROFILE['services/billing_rate_catalog_service.py']
            or any(digests.get('api/v1/billing.py') == profile['api/v1/billing.py']
                for profile in REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS)
            or any(digests.get(path) == digest for path, digest in ENTERPRISE_RENEWAL_CHANGED_MODULES.items())
            or any(digests.get(path) == digest
                   for path, digest in REVIEWED_PERSONAL_ENTERPRISE_REFUND_RECEIPT_MODULES.items()))


def module_digest(path: pathlib.Path) -> str:
    module = ast.parse(path.read_text(encoding='utf-8'))
    return hashlib.sha256(ast.dump(module, include_attributes=False).encode()).hexdigest()


def module_is_reviewed(path: str, digest: str) -> bool:
    return digest in REVIEWED_MODULE_PROFILES.get(path, {EXPECTED_MODULES[path]})


def _wallet_refund_generation(root: pathlib.Path, digests: dict[str, str]) -> bool:
    return (
        any(os.path.lexists(root / path) for path in WALLET_REFUND_ONLY_MODULES)
        or any(digests.get(path) == digest for path, digest in WALLET_REFUND_CHANGED_MODULES.items())
        or any(digests.get(path) == digest for path, digest in ENTERPRISE_PAID_TEXT_CHANGED_MODULES.items())
    )


def wallet_reader(root: pathlib.Path, digests: dict[str, str] | None = None) -> str:
    if digests is None:
        paths = REVIEWED_ENTERPRISE_RENEWAL_PROFILE.keys()
        digests = {path: module_digest(root / path) for path in paths if (root / path).is_file()}
    if _renewal_profile_present(digests):
        for profile in REVIEWED_ENTERPRISE_RENEWAL_GENERATIONS:
            if all(digests.get(path) == digest for path, digest in profile.items()):
                return "supported_refunds"
        return "incompatible"
    if _wallet_refund_generation(root, digests):
        for profile in REVIEWED_WALLET_REFUND_GENERATIONS:
            if all(digests.get(path) == digest for path, digest in profile.items()):
                return "supported_refunds"
        return "incompatible"
    profile = REVIEWED_WALLET_SUBSCRIPTION_PROFILE
    matching = {path for path, digest in profile.items() if digests.get(path) == digest}
    if matching == set(profile):
        return "supported"
    if matching or any(os.path.lexists(root / path) for path in WALLET_ONLY_MODULES):
        return "incompatible"
    return "legacy"


def probe(root: pathlib.Path) -> bool:
    # Parse one module at a time to fit the isolated image probe memory cap.
    paths = REVIEWED_ENTERPRISE_RENEWAL_PROFILE.keys()
    digests = {path: module_digest(root / path) for path in paths if (root / path).is_file()}
    wallet_mode = wallet_reader(root, digests)
    if wallet_mode == "incompatible":
        return False
    if wallet_mode == "supported_refunds":
        approved = set(REVIEWED_ENTERPRISE_RENEWAL_PROFILE if _renewal_profile_present(digests)
                       else REVIEWED_WALLET_REFUND_PROFILE)
    else:
        approved = set()
        for profile in REVIEWED_TRANSITION_PROFILES:
            if profile is REVIEWED_SPONSORED_SCOPE_PROFILE and wallet_mode == "supported":
                # The wallet version changes grant validation in the already
                # reviewed sponsored ledger. The other three modules stay pinned.
                profile = {**profile, WALLET_LEDGER_MODULE: REVIEWED_WALLET_SUBSCRIPTION_PROFILE[WALLET_LEDGER_MODULE]}
            matching = {path for path, digest in profile.items() if digests.get(path) == digest}
            if matching and len(matching) != len(profile):
                return False
            approved.update(matching)
    if not os.path.lexists(root / GIFT_ENTITLEMENT_MODULE):
        for path in PRE_ENTITLEMENT_MODULES:
            digests[path] = digests.get(path) or module_digest(root / path)
        if any(digests[path] != EXPECTED_MODULES[path] for path in PRE_ENTITLEMENT_MODULES):
            return False
        approved.add(GIFT_ENTITLEMENT_MODULE)
    for path in EXPECTED_MODULES:
        if path in ENTRY_MODULES or path in approved:
            continue
        if not module_is_reviewed(path, digests.get(path) or module_digest(root / path)):
            return False
    main, handlers, hook = (root / path for path in ENTRY_MODULES)
    hook_digest = module_digest(hook) if os.path.lexists(hook) else None
    return (module_digest(main), module_digest(handlers), hook_digest) in REVIEWED_ENTRY_PROFILES



def main():
    def timeout(_signum, _frame):
        raise TimeoutError("billing evidence probe deadline exceeded")

    arguments = sys.argv[1:]
    if arguments not in ([], ["--wallet-reader"]):
        sys.exit(2)
    wallet_mode = bool(arguments)
    signal.signal(signal.SIGALRM, timeout)
    signal.alarm(8)
    try:
        root = pathlib.Path(os.environ.get("PRISM_APP_ROOT", "/app/app"))
        result = wallet_reader(root) if wallet_mode else ("supported" if probe(root) else "unsupported")
    except (OSError, SyntaxError, ValueError, TimeoutError):
        result = "incompatible" if wallet_mode else "unsupported"
    finally:
        signal.alarm(0)
    print(result)


if __name__ == "__main__":
    main()
