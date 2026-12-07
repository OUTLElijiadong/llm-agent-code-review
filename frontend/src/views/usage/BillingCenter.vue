<template>
  <div class="billing-page" :aria-busy="loading" data-xiaoling-page="/billing"
    :data-xiaoling-section="currentUserId && pricing ? purchaseScope : ''"
    :data-xiaoling-enterprise-id="walletPageEnterpriseId">
    <header class="page-head">
      <h1 v-if="!user.isAdmin()">我的钱包</h1>
      <button type="button" :disabled="loading || creating" @click="() => load()">刷新</button>
    </header>

    <p v-if="orderError && !paymentDialogVisible" class="error-note" role="alert">{{ orderError }}</p>

    <template v-if="currentUserId">
      <section class="summary-grid" aria-label="账户余额与权益">
        <article class="summary-card">
          <div class="wallet-summary-heading">
            <span>个人积分余额</span>
            <button class="wallet-history-link" type="button" aria-label="个人到账记录" @click="openGrantHistory()">到账记录</button>
          </div>
          <strong>{{ wallet ? number(wallet.available_milli / 1000) : '—' }}</strong>
          <small>{{ walletReadFailed ? '余额加载失败，请刷新' : '积分' }}</small>
        </article>
        <article class="summary-card">
          <span>个人审查员</span>
          <strong>{{ entitlement ? (entitlement.reviewer ? '已开通' : '未开通') : '—' }}</strong>
          <small v-if="entitlementReadFailed">会员状态加载失败，请刷新</small>
        </article>
        <article v-if="purchaseScope === 'enterprise' && selectedEnterprise && !enterpriseListError" class="summary-card">
          <div class="wallet-summary-heading">
            <span>{{ selectedEnterprise.name }} 企业积分</span>
            <button class="wallet-history-link" type="button" aria-label="企业到账记录" @click="openGrantHistory(selectedEnterprise)">到账记录</button>
          </div>
          <strong>{{ enterpriseWallet ? number(enterpriseWallet.available_milli / 1000) : '—' }}</strong>
          <dl class="enterprise-subscription">
            <div v-if="selectedEnterprise.seat_limit != null">
              <dt>已用 / 当前席位</dt>
              <dd>{{ selectedEnterprise.active_member_count ?? '—' }} / {{ selectedEnterprise.seat_limit }}</dd>
            </div>
            <div v-if="selectedEnterprise.subscription_ends_at">
              <dt>当前周期截止</dt>
              <dd>{{ subscriptionDateTime(selectedEnterprise.subscription_ends_at) }}</dd>
            </div>
            <div v-if="selectedEnterprise.next_subscription_seats != null && selectedEnterprise.next_subscription_starts_at">
              <dt>下个已付待生效</dt>
              <dd>
                {{ selectedEnterprise.next_subscription_seats }} 席
                <small>{{ subscriptionDateTime(selectedEnterprise.next_subscription_starts_at) }}</small>
              </dd>
            </div>
          </dl>
          <small v-if="selectedSubscriptionLabel" class="subscription-state">{{ selectedSubscriptionLabel }}</small>
        </article>
      </section>

      <p v-if="enterpriseLinkUnavailable && !enterpriseListError" class="muted" role="status">无法管理链接中的企业。</p>
      <p v-if="pricingError" class="error-note" role="alert">{{ pricingError }}</p>
      <p v-else-if="pricing && !pricing.sales_enabled" class="gate-note" role="status">线上收款暂未开放。</p>
      <p v-else-if="pricing && !onlinePaymentOptions.length" class="gate-note" role="status">线上支付渠道暂不可用。</p>
      <p v-else-if="loadingPricing && !pricing" class="notice" role="status">正在加载商品价格…</p>

      <section v-if="pricing" class="purchase card" aria-label="当前购买设置">
        <div class="purchase-head">
          <div class="purchase-account">
            <span class="purchase-label">当前账户</span>
            <strong class="purchase-account-name">{{ currentAccountLabel }}</strong>
          </div>
          <button
            type="button"
            class="purchase-options-btn"
            aria-haspopup="dialog"
            :aria-label="`更改购买选项，当前：${purchaseSummaryAria}`"
            :disabled="creating || savingRenewal || checkingPrice || paymentDialogVisible"
            @click="openOptionsDialog"
          >更改购买选项</button>
        </div>

        <div class="quick-plan-strip">
          <div class="quick-scope-tabs" role="group" aria-label="快捷切换账户范围">
            <button
              type="button"
              :class="{ active: purchaseScope === 'personal' }"
              :disabled="creating || savingRenewal || checkingPrice"
              @click="quickSelectScope('personal')"
            >个人账户</button>
            <button
              type="button"
              :class="{ active: purchaseScope === 'enterprise' }"
              :disabled="creating || savingRenewal || checkingPrice"
              @click="quickSelectScope('enterprise')"
            >企业账户</button>
          </div>
          <div v-if="purchaseScope === 'personal'" class="quick-product-cards" role="group" aria-label="快捷选择个人商品">
            <button
              type="button"
              class="quick-plan-card"
              :class="{ selected: personalProduct === 'personal_credits' }"
              @click="personalProduct = 'personal_credits'"
            >
              <strong>个人积分充值</strong>
              <span>{{ number(pricing.credit_pack.credits) }} 积分 / 份 · {{ money(pricing.credit_pack.price_fen) }}</span>
            </button>
            <button
              type="button"
              class="quick-plan-card"
              :class="{ selected: personalProduct === 'reviewer_month' }"
              @click="personalProduct = 'reviewer_month'; quantity = 1"
            >
              <strong>审查员月度会员</strong>
              <span>{{ number(pricing.reviewer_month.credits) }} 积分 / 月 · {{ money(pricing.reviewer_month.price_fen) }}</span>
            </button>
          </div>
          <div v-else-if="selectedEnterprise" class="quick-product-cards" role="group" aria-label="快捷选择企业商品">
            <button
              type="button"
              class="quick-plan-card"
              :class="{ selected: enterpriseProduct === 'enterprise_renew' }"
              @click="enterpriseProduct = 'enterprise_renew'"
            >
              <strong>续费企业席位</strong>
              <span>{{ number(pricing.enterprise_seat_month.credits) }} 积分 / 席 · {{ money(pricing.enterprise_seat_month.price_fen) }}</span>
            </button>
            <button
              type="button"
              class="quick-plan-card"
              :class="{ selected: enterpriseProduct === 'enterprise_credits' }"
              @click="enterpriseProduct = 'enterprise_credits'"
            >
              <strong>企业积分充值</strong>
              <span>{{ number(pricing.credit_pack.credits) }} 积分 / 份 · {{ money(pricing.credit_pack.price_fen) }}</span>
            </button>
          </div>
        </div>

        <p v-if="purchaseScope === 'enterprise' && loadingEnterprises && !enterprises.length" role="status">正在加载企业列表…</p>
        <div v-else-if="purchaseScope === 'enterprise' && enterpriseListError" class="purchase-enterprise-error">
          <p class="error-note" role="alert">{{ enterpriseListError }}</p>
          <button type="button" :disabled="loadingEnterprises" @click="() => loadEnterprises()">刷新企业列表</button>
        </div>
        <template v-else>
          <dl class="purchase-summary">
            <div>
              <dt>购买内容</dt>
              <dd>{{ currentProductSummary }}</dd>
            </div>
            <div v-if="purchaseScope === 'enterprise' && !selectedEnterprise">
              <dt>公司名称</dt>
              <dd>{{ enterpriseName.trim() || '未填写（请在购买选项中填写）' }}</dd>
            </div>
            <div v-if="currentQuantityLabel">
              <dt>{{ currentQuantityTitle }}</dt>
              <dd>{{ currentQuantityLabel }}</dd>
            </div>
          </dl>
          <p v-if="currentProductNote" class="muted">{{ currentProductNote }}</p>
          <p v-if="onlinePaymentOptions.length" class="price">应付金额 <strong>{{ money(currentPayableFen) }}</strong></p>
          <div class="purchase-actions">
            <button class="primary" type="button" :disabled="!canCreateCurrentOrder" @click="createCurrentOrder">
              选择支付方式
            </button>
            <button
              v-if="purchaseScope === 'personal' || (selectedEnterprise && !enterpriseListError)"
              class="renewal-settings"
              type="button"
              :disabled="creating || savingRenewal || checkingPrice"
              @click="openAutoRenewal"
            >自动续费设置</button>
          </div>
        </template>
      </section>

      <details v-if="modelRateReferenceRows.length" class="card rate-reference-card">
        <summary>查看当前模型按量计费参考（{{ modelRateReferenceRows.length }} 个模型）</summary>
        <div class="rate-reference-grid">
          <div v-for="rate in modelRateReferenceRows" :key="rate.model" class="rate-reference-item">
            <strong>{{ rate.model }}</strong>
            <span>输入：{{ number(rate.inputCreditsPerMillion) }} 积分（约 ¥{{ rate.inputYuanPerMillion }}）/ 百万 Token</span>
            <span>输出：{{ number(rate.outputCreditsPerMillion) }} 积分（约 ¥{{ rate.outputYuanPerMillion }}）/ 百万 Token</span>
          </div>
        </div>
        <p class="muted">精确按实际 Token 与单次向上取整毫积分扣费（1 积分 = 1,000 毫积分），参考人民币按当前积分包单价折算。</p>
      </details>

      <PrismOptionsDialog v-if="currentUserId && pricing" v-model="optionsDialogVisible" title="购买选项">
        <form class="options-form" @submit.prevent="submitOptionsForm">
          <fieldset class="options-fieldset">
            <legend>购买范围</legend>
            <div class="payment-options options-scope-group" role="radiogroup" aria-label="购买范围">
              <label class="payment-choice" :class="{ 'is-selected': optionsDraft.scope === 'personal' }">
                <input v-model="optionsDraft.scope" type="radio" name="billing-options-scope" value="personal" @change="handleDraftScopeChange" />
                <span>个人账户</span>
              </label>
              <label class="payment-choice" :class="{ 'is-selected': optionsDraft.scope === 'enterprise' }">
                <input v-model="optionsDraft.scope" type="radio" name="billing-options-scope" value="enterprise" @change="handleDraftScopeChange" />
                <span>企业账户</span>
              </label>
            </div>
          </fieldset>

          <template v-if="optionsDraft.scope === 'personal'">
            <label class="field"><span>购买内容</span>
              <select v-model="optionsDraft.personalProduct" aria-label="购买内容">
                <option value="personal_credits">积分充值包 · {{ number(pricing.credit_pack.credits) }} 积分 / {{ money(pricing.credit_pack.price_fen) }}</option>
                <option value="reviewer_month">审查员月度会员 · {{ number(pricing.reviewer_month.credits) }} 积分 / {{ money(pricing.reviewer_month.price_fen) }}</option>
              </select>
            </label>
            <template v-if="optionsDraft.personalProduct === 'personal_credits'">
              <label class="field"><span>充值包数量</span>
                <input v-model.number="optionsDraft.personalQuantity" type="number" min="1" max="100" step="1" inputmode="numeric" />
              </label>
              <p v-if="draftQuantityError" class="error-note options-field-error" role="alert">{{ draftQuantityError }}</p>
            </template>
            <p v-else class="muted">会员权益按自然月周期发放。已有永久审查员权益不会因购买订单而重复升级。</p>
          </template>

          <template v-else>
            <p v-if="loadingEnterprises && !enterprises.length" role="status">正在加载企业列表…</p>
            <div v-else-if="enterpriseListError" class="options-enterprise-error">
              <p class="error-note" role="alert">{{ enterpriseListError }}</p>
              <button type="button" :disabled="loadingEnterprises" @click="() => loadEnterprises()">刷新企业列表</button>
            </div>
            <template v-else>
              <label v-if="managedEnterprises.length" class="field"><span>管理企业</span>
                <select :value="draftSelectedEnterprise?.id ?? ''" aria-label="管理企业" @change="selectDraftEnterprise">
                  <option v-if="draftEnterpriseUnavailable" disabled value="">重新选择企业</option>
                  <option v-for="company in managedEnterprises" :key="company.id" :value="company.id">{{ company.name }}</option>
                </select>
              </label>
              <p v-if="draftEnterpriseUnavailable" class="error-note" role="alert">
                企业管理权限已变更。{{ managedEnterprises.length ? '请重新选择企业。' : '请关闭后重新打开购买选项。' }}
              </p>
              <template v-else-if="draftSelectedEnterprise">
                <label class="field"><span>购买内容</span>
                  <select v-model="optionsDraft.enterpriseProduct" aria-label="购买内容" @change="optionsDraft.editedRenewalSeats = null">
                    <option value="enterprise_renew">续费企业席位</option>
                    <option value="enterprise_credits">企业积分充值包</option>
                  </select>
                </label>
                <template v-if="optionsDraft.enterpriseProduct === 'enterprise_renew'">
                  <label class="field"><span>本次续费席位</span>
                    <input v-model.number="draftRenewalSeats" type="number" min="1" max="10000" step="1" inputmode="numeric" />
                    <small>续费周期开始时应用新席位数。缩减席位会保留现有成员。</small>
                  </label>
                  <p v-if="draftQuantityError" class="error-note options-field-error" role="alert">{{ draftQuantityError }}</p>
                </template>
                <template v-else>
                  <label class="field"><span>积分充值包数量</span>
                    <input v-model.number="optionsDraft.enterpriseCreditsQuantity" type="number" min="1" max="100" step="1" inputmode="numeric" />
                  </label>
                  <p v-if="draftQuantityError" class="error-note options-field-error" role="alert">{{ draftQuantityError }}</p>
                </template>
              </template>
              <template v-else>
                <h3 class="options-subtitle">开通企业</h3>
                <label class="field"><span>公司名称</span>
                  <input
                    v-model.trim="optionsDraft.enterpriseName"
                    maxlength="120"
                    autocomplete="organization"
                    placeholder="输入公司名称"
                    @input="draftEnterpriseNameTouched = true"
                  />
                </label>
                <p v-if="draftEnterpriseNameError" class="error-note options-field-error" role="alert">{{ draftEnterpriseNameError }}</p>
                <label class="field"><span>首期席位数</span>
                  <input v-model.number="optionsDraft.createSeats" type="number" min="1" max="10000" step="1" inputmode="numeric" />
                  <small>每席位每周期含 {{ number(pricing.enterprise_seat_month.credits) }} 积分<span v-if="onlinePaymentOptions.length">，价格 {{ money(pricing.enterprise_seat_month.price_fen) }}/席位</span></small>
                </label>
                <p v-if="draftQuantityError" class="error-note options-field-error" role="alert">{{ draftQuantityError }}</p>
              </template>
            </template>
          </template>

          <p v-if="onlinePaymentOptions.length" class="options-preview" role="status" aria-atomic="true"
            :class="{ 'billing-dialog-status': draftPayableFen === null }">
            <template v-if="draftPayableFen !== null">
              预计应付 <strong>{{ formatBillingCash(draftPayableFen, 'yuan') }}</strong>
            </template>
          </p>
        </form>
        <template #footer>
          <button type="button" class="options-action-btn" @click="closeOptionsDialog">取消</button>
          <button type="button" class="primary options-action-btn" :disabled="!canApplyOptions" @click="applyOptions">应用</button>
        </template>
      </PrismOptionsDialog>

      <section v-if="purchaseScope === 'enterprise' && selectedEnterprise && !enterpriseListError"
        class="card orders-panel" aria-labelledby="enterprise-order-heading" :aria-busy="enterpriseHistory.loading">
        <div class="section-head">
          <h2 id="enterprise-order-heading">{{ selectedEnterprise.name }} 企业订单</h2>
          <button type="button" :disabled="enterpriseHistory.loading" @click="refreshEnterpriseOrders()">
            刷新企业订单
          </button>
        </div>
        <p v-if="enterpriseHistory.error" class="error-note" role="alert">{{ enterpriseHistory.error }}</p>
        <p v-if="enterpriseHistory.loading && !enterpriseHistory.items.length" role="status">正在加载企业账单…</p>
        <p v-else-if="!enterpriseHistory.items.length && !enterpriseHistory.error" class="muted">该企业暂无已记录订单。</p>
        <div v-if="enterpriseHistory.items.length" class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in enterpriseHistory.items" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ orderAmount(order) }}</td>
              <td>{{ orderStatus(order) }}</td><td>{{ dateTime(order.created_at) }}</td>
              <td><button type="button" @click="selectOrder(order)">查看</button></td>
            </tr></tbody>
          </table>
        </div>
        <button v-if="enterpriseHistory.cursor" class="orders-more" type="button"
          :aria-disabled="enterpriseHistory.loading" @click="loadEarlierOrders(enterpriseHistory, selectedEnterprise.id, $event)">加载更早订单</button>
      </section>

      <section v-if="activeOrder && canUseOrderActions(activeOrder)" class="card order-resume" aria-label="当前订单">
        <div>
          <span class="muted">当前订单</span>
          <p>{{ productName(activeOrder.product) }} · {{ orderStatus(activeOrder) }}</p>
        </div>
        <button type="button" @click="selectOrder(activeOrder)">
          {{ canCancelOrder(activeOrder) ? '继续支付' : '查看订单' }}
        </button>
      </section>

      <section class="card orders-panel" aria-labelledby="personal-order-heading" :aria-busy="personalHistory.loading">
        <div class="section-head">
          <h2 id="personal-order-heading">我的订单</h2>
          <button type="button" :disabled="personalHistory.loading" @click="loadOrders()">刷新订单</button>
        </div>
        <p v-if="personalHistory.error" class="error-note" role="alert">{{ personalHistory.error }}</p>
        <p v-if="personalHistory.loading && !personalHistory.items.length" role="status">正在加载订单…</p>
        <p v-else-if="!personalHistory.items.length && !personalHistory.error" class="muted">暂无由当前账号创建的订单。</p>
        <div v-if="personalHistory.items.length" class="table-wrap">
          <table>
            <thead><tr><th>订单号</th><th>商品</th><th>金额</th><th>状态</th><th>创建时间</th><th>操作</th></tr></thead>
            <tbody><tr v-for="order in personalHistory.items" :key="order.order_no">
              <td>{{ order.order_no }}</td><td>{{ productName(order.product) }}</td><td>{{ orderAmount(order) }}</td>
              <td>{{ orderStatus(order) }}</td><td>{{ dateTime(order.created_at) }}</td>
              <td>
                <span v-if="order.detail_access === 'unavailable'" class="muted">暂不可查看</span>
                <button v-else type="button" @click="selectOrder(order)">{{ order.detail_access === 'personal_receipt' ? '查看收据' : '查看' }}</button>
              </td>
            </tr></tbody>
          </table>
        </div>
        <button v-if="personalHistory.cursor" class="orders-more" type="button"
          :aria-disabled="personalHistory.loading" @click="loadEarlierOrders(personalHistory, null, $event)">加载更早订单</button>
      </section>
    </template>

    <el-dialog
      v-model="paymentDialogVisible"
      :title="paymentDialogTitle"
      width="440px"
      align-center
      append-to-body
      class="billing-payment-dialog"
      modal-class="billing-payment-overlay"
      transition="billing-payment-fade"
      :close-on-click-modal="!creating && !savingRenewal && !renewalOrderSource"
      :close-on-press-escape="!creating && !savingRenewal"
      :show-close="!creating && !savingRenewal && !renewalOrderSource"
      :before-close="beforePaymentDialogClose"
      @open-auto-focus="focusRenewalEntry"
    >
      <component
        :is="renewalDialog ? 'div' : 'p'"
        v-payment-dialog-description="paymentDialog?.kind"
        class="billing-dialog-status"
        :role="renewalDialog ? undefined : 'status'"
        :aria-live="renewalDialog ? 'polite' : undefined"
        aria-atomic="true"
      >
        {{ paymentDialogStatus }}
      </component>
      <WalletGrantHistory v-if="grantHistoryDialog" :enterprise-id="grantHistoryDialog.enterpriseId"
        :account-name="grantHistoryDialog.accountName" :scope="grantHistoryDialog.scope" />
      <template v-else-if="checkoutIntent">
        <dl class="checkout-summary">
          <div><dt>商品</dt><dd>{{ productName(checkoutIntent.product) }}</dd></div>
          <div v-if="checkoutIntent.product !== 'reviewer_month'">
            <dt>{{ isEnterpriseSeatOrder(checkoutIntent.product) ? '席位数' : '数量' }}</dt><dd>{{ checkoutIntent.quantity }}</dd>
          </div>
          <div v-if="checkoutEnterpriseName"><dt>企业</dt><dd>{{ checkoutEnterpriseName }}</dd></div>
          <div class="checkout-total">
            <dt>{{ checkoutTotalLabel }}</dt>
            <dd>{{ checkoutTotal }}</dd>
          </div>
          <div v-if="paymentChannel === 'wallet' && walletQuote"><dt>可用余额</dt><dd>{{ points(walletQuote.available_milli) }}</dd></div>
        </dl>
        <div class="payment-options" role="radiogroup" aria-label="支付方式">
          <label
            v-for="option in checkoutPaymentOptions"
            :key="option.value"
            class="payment-choice"
            :class="{ 'is-selected': paymentChannel === option.value }"
          >
            <input v-model="paymentChannel" type="radio" name="payment-channel" :value="option.value"
              :disabled="creating" @change="checkoutChannelChanged = true" />
            <span>{{ option.label }}</span>
          </label>
        </div>
        <p v-if="pricingError" class="error-note" role="alert">{{ pricingError }}</p>
        <p v-else-if="!checkoutPaymentOptions.length" class="error-note" role="status">当前没有可用的支付渠道。</p>
        <div v-if="paymentChannel === 'wallet'" class="wallet-feedback">
          <p v-if="walletQuoting" class="muted">正在核对积分报价…</p>
          <p v-if="walletError" class="error-note" role="alert">{{ walletError }}</p>
          <p v-else-if="walletBalanceInsufficient" class="error-note">积分余额不足。</p>
          <p v-else-if="walletAttempt && !creating" class="muted" role="status">上次扣款结果待确认，可按原报价恢复。</p>
          <button v-if="walletError && !walletQuote" type="button" :disabled="walletQuoting || creating" @click="loadWalletQuote()">重新报价</button>
        </div>
      </template>

      <section v-else-if="renewalDialog" ref="renewalPanel" class="renewal-panel" tabindex="-1"
        aria-label="自动续费设置" :aria-busy="loadingRenewal || savingRenewal">
        <p class="muted">{{ renewalDialog.enterpriseId ? checkoutRenewalEnterpriseName : '个人审查员月度会员' }}</p>
        <p v-if="loadingRenewal" class="muted">正在读取授权…</p>
        <p v-else-if="renewalSaved">{{ renewalSettings?.enabled ? '已授权自动续费。' : '已关闭自动续费。' }}</p>
        <template v-else-if="renewalSettings">
          <label class="payment-choice">
            <input v-model="renewalEnabled" type="checkbox" :disabled="savingRenewal || renewalNeedsRead" />
            <span>启用自动续费</span>
          </label>
          <template v-if="renewalEnabled">
            <label v-if="renewalDialog.enterpriseId" class="field"><span>每期续费席位</span>
              <input v-model.number="renewalQuantity" type="number" min="1" max="10000" step="1" :disabled="savingRenewal || renewalNeedsRead" />
            </label>
            <label class="field"><span>每期扣款上限（积分）</span>
              <input v-model.trim="renewalLimit" type="text" inputmode="decimal" :disabled="savingRenewal || renewalNeedsRead" />
            </label>
            <p class="muted">已授权的续费从当前账户的积分余额扣除，超过上限或余额不足时跳过。可随时关闭。</p>
          </template>
        </template>
        <section v-if="shownRenewalAttempt" class="renewal-attempt" aria-label="上次自动续费">
          <div>
            <h3>上次自动续费 · {{ renewalAttemptLabel }}</h3>
            <time class="muted" :datetime="shownRenewalAttempt.at">{{ dateTime(shownRenewalAttempt.at) }}</time>
          </div>
          <button v-if="shownRenewalAttempt.order_no && shownRenewalAttempt.order_status" type="button"
            :disabled="savingRenewal" @click="showRenewalOrder">查看订单</button>
        </section>
        <p v-if="renewalError" class="error-note" role="alert">{{ renewalError }}</p>
        <button v-if="renewalError && (!renewalSettings || renewalNeedsRead)" type="button"
          :disabled="loadingRenewal || savingRenewal" @click="loadAutoRenewal">重新读取</button>
      </section>

      <section v-else-if="shownOrder" class="order-panel" :aria-label="paymentDialogTitle">
        <dl class="order-meta">
          <div><dt>状态</dt><dd>{{ orderStatus(shownOrder) }}</dd></div>
          <div><dt>商品</dt><dd>{{ productName(shownOrder.product) }}</dd></div>
          <div><dt>{{ shownOrder.channel === 'wallet' ? '积分扣款' : '金额' }}</dt><dd>{{ orderAmount(shownOrder, 'yuan') }}</dd></div>
          <div v-if="isEnterpriseSeatOrder(shownOrder.product)"><dt>席位数</dt><dd>{{ shownOrder.quantity }}</dd></div>
          <div v-if="shownOrder.starts_at && shownOrder.ends_at">
            <dt>{{ refundReceipt ? '原订阅周期' : '订阅周期' }}</dt>
            <dd>{{ subscriptionDateTime(shownOrder.starts_at) }} 至 {{ subscriptionDateTime(shownOrder.ends_at) }}</dd>
          </div>
          <div><dt>订单号</dt><dd>{{ shownOrder.order_no }}</dd></div>
          <div v-if="isPersonalReceipt(shownOrder) && shownOrder.paid_at">
            <dt>付款时间</dt><dd>{{ subscriptionDateTime(shownOrder.paid_at) }}</dd>
          </div>
          <template v-if="refundReceipt">
            <div><dt>已退积分</dt><dd>{{ refundReceipt.points }} 积分</dd></div>
            <div><dt>退款完成时间</dt><dd>{{ subscriptionDateTime(refundReceipt.completedAt) }}</dd></div>
            <div><dt>退款单号</dt><dd>{{ refundReceipt.refundNo }}</dd></div>
          </template>
          <div v-if="canCancelOrder(shownOrder) && shownOrder.payment_expires_at">
            <dt>付款有效期</dt><dd>{{ dateTime(shownOrder.payment_expires_at) }}</dd>
          </div>
        </dl>
        <div v-if="canCancelOrder(shownOrder) && shownOrder.payment_code_url" class="qr-area">
          <img v-if="qrDataUrl" :src="qrDataUrl" alt="支付二维码，请使用对应支付应用扫码" />
          <p v-if="qrError" class="error-note" role="alert">二维码生成失败，可复制支付链接。</p>
          <p v-else class="muted">请使用{{ shownOrder.channel === 'alipay' ? '支付宝' : '微信' }}扫码付款。</p>
          <div class="order-actions">
            <a :href="shownOrder.payment_code_url">打开支付链接</a>
            <button type="button" @click="copyPaymentCode">
              复制链接<span v-if="paymentCopyFeedback === 'copied'" aria-hidden="true"> ✓</span>
            </button>
          </div>
          <label v-if="paymentCopyFeedback === 'manual'" class="field payment-link-fallback">
            <span>手动复制支付链接</span>
            <input ref="paymentLinkField" type="text" :value="shownOrder.payment_code_url" readonly
              spellcheck="false" @focus="paymentLinkField?.select()" />
          </label>
        </div>

        <div v-if="canCancelOrder(shownOrder)" class="order-actions">
          <template v-if="confirmingCancellation">
            <button type="button" :disabled="orderLoading" @click="confirmingCancellation = false">保留订单</button>
            <button type="button" :disabled="orderLoading" @click="cancelActiveOrder">确认关闭订单</button>
          </template>
          <button v-else type="button" :disabled="orderLoading" @click="confirmingCancellation = true">
            关闭未支付订单
          </button>
        </div>
        <form v-if="canUseOrderActions(shownOrder) && shownOrder.status === 'paid' && activeRefund === null
          && (!orderLoading || orderActivity === 'refund')" ref="refundForm" class="refund-form" @submit.prevent="submitRefund">
          <label class="field"><span>申请退款原因</span>
            <textarea v-model.trim="refundReason" maxlength="500" rows="2" :readonly="orderActivity === 'refund'" />
          </label>
          <p v-if="shownOrder.channel === 'wallet'" class="muted">审核通过后，原扣款积分退回付款钱包。已使用或预占的权益会影响退款。</p>
          <p v-else class="muted">退款由平台审核。已使用或预占的积分及订阅、席位订单需按退款规则处理。</p>
          <button type="submit" :disabled="!refundReason.trim()" :aria-disabled="orderActivity === 'refund' || undefined">
            {{ orderActivity === 'refund' ? '正在提交退款申请…' : '提交退款申请' }}
          </button>
        </form>
        <p v-if="refundNeedsRead && !orderLoading && !orderError" class="error-note" role="alert">退款状态暂不可用。</p>
        <div v-if="canUseOrderActions(shownOrder) && activeRefund" class="refund-status">
          <strong>退款状态 {{ refundStatus(activeRefund.status) }}</strong>
          <p>{{ activeRefund.review_note || activeRefund.reason }}</p>
        </div>
      </section>
      <p v-else-if="orderLoading" class="muted">正在加载订单…</p>
      <p v-if="orderError" class="error-note" role="alert">{{ orderError }}</p>

      <template #footer>
        <div class="checkout-actions">
          <template v-if="checkoutIntent">
            <button type="button" :disabled="creating" @click="closePaymentDialog">返回</button>
            <button class="primary" type="button" :disabled="!canConfirmCheckout" @click="confirmCheckout">
              {{ paymentChannel === 'wallet' ? walletCheckoutLabel : (checkingPrice ? '正在核对价格…' : creating ? '正在创建订单…' : '确认并创建订单') }}
            </button>
          </template>
          <template v-else-if="renewalDialog">
            <button ref="renewalExitButton" type="button" :disabled="savingRenewal" @click="closePaymentDialog">
              {{ renewalSaved ? '关闭' : '返回' }}
            </button>
            <button v-if="!renewalSaved" class="primary" type="button" :disabled="!canSaveRenewal && !savingRenewal"
              :aria-disabled="savingRenewal || undefined" @click="saveAutoRenewal">
              {{ savingRenewal ? '正在保存…' : renewalEnabled ? '确认授权' : '确认关闭续费' }}
            </button>
          </template>
          <template v-else>
            <button v-if="renewalOrderSource" ref="renewalReturnButton" type="button" @click="returnToRenewalSettings">
              返回续费设置
            </button>
            <button v-else ref="orderCloseButton" type="button" @click="closePaymentDialog">关闭</button>
            <button
              v-if="shownOrder && canUseOrderActions(shownOrder)"
              ref="orderRefreshButton"
              :class="{ primary: !enterpriseEntryId }"
              type="button"
              :disabled="orderLoading"
              @click="refreshActiveOrder"
            >{{ orderRefreshLabel }}</button>
            <RouterLink
              v-if="enterpriseEntryId && !orderLoading"
              class="primary checkout-enterprise"
              :to="{ path: '/enterprise', query: { enterprise_id: String(enterpriseEntryId) } }"
            >进入企业</RouterLink>
          </template>
        </div>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import QRCode from 'qrcode'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch, type DirectiveBinding } from 'vue'
import { useRoute } from 'vue-router'
import { useUserStore } from '@/stores/user'
import { useWorkspaceStore } from '@/stores/workspace'
import { listMyEnterprises, type Enterprise } from '@/api/enterprise'
import {
  cancelBillingOrder, createBillingOrder, getBillingEntitlement, getBillingOrderDecimal, getBillingOrderHistory,
  getBillingPricing, getBillingRefundDecimal, getBillingWallet, getEnterpriseBillingWallet, refreshBillingOrder, requestBillingRefund,
  type BillingOrder, type BillingOrderDecimal, type BillingOrderHistoryPage, type BillingOrderView, type BillingPricing,
  type BillingRefund, type BillingRefundDecimal,
} from '@/api/billing'
import {
  buyWalletSubscription, getWalletAutoRenewal, quoteWalletSubscription, updateWalletAutoRenewal,
  type WalletAutoRenewal, type WalletAutoRenewalUpdate, type WalletSubscription,
  type WalletSubscriptionPurchase, type WalletSubscriptionQuote,
} from '@/api/billingWallet'
import { getToken } from '@/utils/token'
import { billingErrorCode } from '@/utils/billingErrorCode'
import { formatBillingCash, formatBillingCredits } from '@/utils/billingAmounts'
import PrismOptionsDialog from '@/components/common/PrismOptionsDialog.vue'
import WalletGrantHistory from './WalletGrantHistory.vue'

type WalletPurchaseAttempt = Pick<WalletSubscriptionPurchase,
  'client_request_id' | 'expected_pricing_version' | 'expected_amount_milli'>

type DisplayOrder = BillingOrderView | BillingOrderDecimal

type OrderHistoryState = {
  items: BillingOrderHistoryPage['items']
  cursor: string | null
  loading: boolean
  error: string
  pending: AbortController | null
}
function createOrderHistory() {
  return reactive<OrderHistoryState>({ items: [], cursor: null, loading: false, error: '', pending: null })
}

const route = useRoute()
const user = useUserStore()
const workspace = useWorkspaceStore()
const currentUserId = computed(() => Number(user.profile?.id ?? 0))
const pricing = ref<BillingPricing | null>(null)
const wallet = ref<{ available_milli: number } | null>(null)
const entitlement = ref<{ reviewer: boolean; enforcement_enabled: boolean } | null>(null)
const enterprises = ref<Enterprise[]>([])
const enterpriseWallet = ref<{ available_milli: number } | null>(null)
const personalHistory = createOrderHistory()
const enterpriseHistory = createOrderHistory()
const activeOrder = ref<DisplayOrder | null>(null)
const activeRefund = ref<BillingRefund | BillingRefundDecimal | null>()
const qrDataUrl = ref('')
const qrError = ref(false)
const loading = ref(false)
const loadingEnterprises = ref(false)
const enterpriseListError = ref('')
const creating = ref(false)
const orderActivity = ref<'load' | 'refresh' | 'cancel' | 'refund' | null>(null)
const orderLoading = computed(() => orderActivity.value !== null)
const loadingPricing = ref(false)
const pricingError = ref('')
const walletReadFailed = ref(false)
const entitlementReadFailed = ref(false)
const orderError = ref('')
const entryScope = computed(() => route.query.scope === 'enterprise' ? 'enterprise' : 'personal')
type PurchaseScope = 'personal' | 'enterprise'
const purchaseScope = ref<PurchaseScope>(entryScope.value)
const linkedEnterpriseId = computed(() => {
  const query = route.query.enterprise_id
  if (typeof query !== 'string' || !/^[1-9]\d*$/.test(query)) return null
  const id = Number(query)
  return Number.isSafeInteger(id) ? id : null
})
const enterpriseLinkUnavailable = ref(false)
let pendingEnterpriseLink = linkedEnterpriseId.value
let pendingPaidEnterprise: number | null = null
const personalProduct = ref<'personal_credits' | 'reviewer_month'>('personal_credits')
const enterpriseProduct = ref<'enterprise_renew' | 'enterprise_credits'>('enterprise_renew')
const selectedEnterpriseId = ref<number | null>(null)
const enterpriseName = ref('')
const quantity = ref(1)
const editedRenewalSeats = ref<number | null>(null)
type CheckoutIntent = Omit<Parameters<typeof createBillingOrder>[0],
  'client_request_id' | 'channel' | 'expected_pricing_version' | 'expected_amount_fen'>
type RenewalDraft = {
  baseline: Pick<WalletAutoRenewal, 'enabled' | 'quantity' | 'max_amount_milli' | 'authorized_at'>
  enabled: boolean
  quantity: number
  limit: string
}
type RenewalSource = { enterpriseId: number | null; draft?: RenewalDraft }
type PaymentDialog =
  | { kind: 'checkout'; intent: CheckoutIntent }
  | { kind: 'order'; orderNo: string; enterpriseId: number | null; loaded: boolean; receiptHint?: boolean; renewalSource?: RenewalSource }
  | { kind: 'renewal'; enterpriseId: number | null; draft?: RenewalDraft }
  | { kind: 'grant-history'; enterpriseId: number | null; accountName: string; scope: ReturnType<typeof capturePaymentScope> }

// ElDialog assigns its entire body as the description of the dialog. Keep
// the structured order and renewal content available through normal navigation.
function syncPaymentDialogDescription(region: HTMLElement, { value }: DirectiveBinding<PaymentDialog['kind'] | undefined>) {
  if (!value) return
  const dialog = region.closest('[role="dialog"]')
  if (!dialog) return
  if (value === 'renewal' || value === 'order') {
    dialog.removeAttribute('aria-describedby')
  } else if (!dialog.hasAttribute('aria-describedby') && region.parentElement?.id) {
    dialog.setAttribute('aria-describedby', region.parentElement.id)
  }
}

const vPaymentDialogDescription = {
  mounted: syncPaymentDialogDescription,
  updated: syncPaymentDialogDescription,
}

const paymentDialog = ref<PaymentDialog | null>(null)
const paymentDialogVisible = computed({
  get: () => paymentDialog.value !== null,
  set: (visible: boolean) => { if (!visible) closePaymentDialog() },
})
const checkoutIntent = computed(() => paymentDialog.value?.kind === 'checkout' ? paymentDialog.value.intent : null)
const shownOrder = computed(() => {
  const dialog = paymentDialog.value
  const order = activeOrder.value
  return dialog?.kind === 'order' && dialog.loaded && order?.order_no === dialog.orderNo ? order : null
})
function isPersonalReceipt(order: DisplayOrder) {
  return order.detail_access === 'personal_receipt'
}

function canUseOrderActions(order: DisplayOrder) {
  return order.detail_access === undefined || order.detail_access === 'order'
}

function hasRefundStatus(order: DisplayOrder) {
  return canUseOrderActions(order) && (order.status === 'paid' || order.status === 'refunded')
}

const refundNeedsRead = computed(() =>
  shownOrder.value !== null && hasRefundStatus(shownOrder.value) && activeRefund.value === undefined,
)
const orderRefreshLabel = computed(() => {
  if (refundNeedsRead.value) return '重新查询退款状态'
  return shownOrder.value?.channel === 'wallet' ? '刷新订单状态' : '查询支付状态'
})

function paidNewEnterpriseId(order: DisplayOrder | null): number | null {
  if (!order || !canUseOrderActions(order)) return null
  const id = order.enterprise_id
  return order.product === 'enterprise_create' && order.status === 'paid'
    && typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? id : null
}

const enterpriseEntryId = computed(() => {
  const id = paidNewEnterpriseId(shownOrder.value)
  return id && !enterpriseListError.value && !loadingEnterprises.value
    && enterprises.value.some(company => company.id === id && company.status === 'active') ? id : null
})
const refundReceipt = computed(() => {
  const order = shownOrder.value
  if (!order || !isPersonalReceipt(order) || order.status !== 'refunded' || order.payment_status !== 'refunded') return null
  const { refunded_milli: amountMilli, refunded_at: completedAt, refund_no: refundNo } = order
  const points = formatBillingCredits(amountMilli)
  if (!points || points === '0' || !completedAt || !refundNo) return null
  return { points, completedAt, refundNo }
})
const confirmingCancellation = ref(false)
const paymentChannel = ref<DisplayOrder['channel']>('alipay')
const checkoutChannelChanged = ref(false)
const checkoutPricingVersion = ref<string | null>(null)
const checkingPrice = ref(false)
const refundReason = ref('')
const refundForm = ref<HTMLFormElement | null>(null)
const orderCloseButton = ref<HTMLButtonElement | null>(null)
const orderRefreshButton = ref<HTMLButtonElement | null>(null)
const paymentLinkField = ref<HTMLInputElement | null>(null)
const paymentCopyFeedback = ref<'copied' | 'manual' | null>(null)
const walletQuote = ref<WalletSubscriptionQuote | null>(null)
const walletAttempt = ref<WalletPurchaseAttempt | null>(null)
const walletQuoting = ref(false)
const walletError = ref('')
const grantHistoryDialog = computed(() => paymentDialog.value?.kind === 'grant-history' ? paymentDialog.value : null)
const renewalDialog = computed(() => paymentDialog.value?.kind === 'renewal' ? paymentDialog.value : null)
const renewalOrderSource = computed(() => paymentDialog.value?.kind === 'order' ? paymentDialog.value.renewalSource : undefined)
const renewalPanel = ref<HTMLElement | null>(null)
const renewalExitButton = ref<HTMLButtonElement | null>(null)
const renewalReturnButton = ref<HTMLButtonElement | null>(null)
const paymentDialogTitle = computed(() => {
  if (grantHistoryDialog.value) return '赠送积分记录'
  if (checkoutIntent.value) return '选择支付方式'
  if (renewalDialog.value) return '自动续费'
  const dialog = paymentDialog.value
  const isReceipt = shownOrder.value ? isPersonalReceipt(shownOrder.value) : dialog?.kind === 'order' && dialog.receiptHint
  return isReceipt ? '付款收据' : '订单详情'
})
const renewalSettings = ref<WalletAutoRenewal | null>(null)
const renewalEnabled = ref(false)
const renewalQuantity = ref(1)
const renewalLimit = ref('')
const loadingRenewal = ref(false)
const announceRenewalRead = ref(false)
const renewalReadAnnouncementDelayMs = 500
const savingRenewal = ref(false)
const renewalSaved = ref(false)
const renewalNeedsRead = ref(false)
const renewalError = ref('')
const shownRenewalAttempt = computed(() =>
  !loadingRenewal.value && !renewalNeedsRead.value ? renewalSettings.value?.last_attempt : null)
const renewalAttemptLabel = computed(() => {
  const attempt = shownRenewalAttempt.value
  if (!attempt) return ''
  if (attempt.status === 'price_limit') return '超过授权上限，未扣款'
  if (attempt.status === 'insufficient_balance') return '积分余额不足，未扣款'
  if (attempt.order_status === 'refunded') return '已退款'
  return attempt.order_status === 'paid' ? '已扣款' : '订单状态待核对'
})
let generation = 0
let pageGeneration = 0
let walletQuoteGeneration = 0
let orderGeneration = 0
let paymentCopyRequest = 0
let checkoutGeneration = 0
let enterprisesGeneration = 0
let enterpriseWalletGeneration = 0
const pendingOrderKeys = new Map<string, string>()
let pendingOrderStorageUnavailable = false
const pendingWalletAttempts = new Map<string, WalletPurchaseAttempt>()

const managedEnterprises = computed(() => enterprises.value.filter(item => item.role === 'owner' || item.role === 'admin'))
const selectedEnterprise = computed(() => managedEnterprises.value.find(item => item.id === selectedEnterpriseId.value) ?? null)
const walletPageEnterpriseId = computed(() => currentUserId.value && pricing.value && purchaseScope.value === 'enterprise'
  && !loadingEnterprises.value && !enterpriseListError.value && !enterpriseLinkUnavailable.value
  ? selectedEnterprise.value?.id : undefined)
const selectedSubscriptionLabel = computed(() => {
  const status = selectedEnterprise.value?.subscription_status
  return status ? ({ active: '订阅有效', grace: '续费宽限期', expired: '订阅已过期', none: '' } as const)[status] : ''
})
const defaultEnterpriseSeats = computed(() => {
  const seats = selectedEnterprise.value?.seat_limit
  return typeof seats === 'number' && Number.isSafeInteger(seats) && seats >= 1 && seats <= 10_000 ? seats : 1
})
const renewalSeatQuantity = computed({
  get: () => editedRenewalSeats.value ?? defaultEnterpriseSeats.value,
  set: (value: number) => { editedRenewalSeats.value = value },
})
const purchaseQuantity = computed(() => purchaseScope.value === 'enterprise' && selectedEnterprise.value
  && enterpriseProduct.value === 'enterprise_renew' ? renewalSeatQuantity.value : quantity.value)
const checkoutEnterpriseName = computed(() => {
  const intent = checkoutIntent.value
  if (intent?.enterprise_name) return intent.enterprise_name
  if (intent?.enterprise_id) {
    return managedEnterprises.value.find(item => item.id === intent.enterprise_id)?.name ?? ''
  }
  return ''
})
const quantityMaximum = computed(() => {
  if (purchaseScope.value === 'personal') return 100
  if (!selectedEnterprise.value || enterpriseProduct.value === 'enterprise_renew') return 10000
  return 100
})
const validQuantity = computed(() => Number.isSafeInteger(purchaseQuantity.value) && purchaseQuantity.value >= 1
  && purchaseQuantity.value <= quantityMaximum.value)
const personalTotalFen = computed(() => personalProduct.value === 'reviewer_month'
  ? pricing.value?.reviewer_month.price_fen ?? 0
  : (pricing.value?.credit_pack.price_fen ?? 0) * (validQuantity.value ? quantity.value : 0))
const enterpriseTotalFen = computed(() => (selectedEnterprise.value && enterpriseProduct.value === 'enterprise_renew'
  ? pricing.value?.enterprise_seat_month.price_fen ?? 0
  : pricing.value?.credit_pack.price_fen ?? 0) * (validQuantity.value ? purchaseQuantity.value : 0))
const enterpriseCreateTotalFen = computed(() => (pricing.value?.enterprise_seat_month.price_fen ?? 0)
  * (validQuantity.value ? quantity.value : 0))
const canPurchase = computed(() => Boolean(pricing.value && !loadingPricing.value && !pricingError.value && !creating.value))
const canCreatePersonal = computed(() => Boolean(canPurchase.value
  && (personalProduct.value === 'reviewer_month' || (onlinePaymentOptions.value.length && validQuantity.value))))
const canCreateEnterprise = computed(() => Boolean(canPurchase.value && !loadingEnterprises.value && validQuantity.value
  && (selectedEnterprise.value
    ? enterpriseProduct.value === 'enterprise_renew' || onlinePaymentOptions.value.length
    : enterpriseName.value.trim())))
const canCreateCurrentOrder = computed(() =>
  purchaseScope.value === 'personal' ? canCreatePersonal.value : canCreateEnterprise.value)
const currentPayableFen = computed(() => {
  if (purchaseScope.value === 'personal') return personalTotalFen.value
  return selectedEnterprise.value ? enterpriseTotalFen.value : enterpriseCreateTotalFen.value
})
const currentAccountLabel = computed(() => {
  if (purchaseScope.value === 'personal') return '个人账户'
  if (loadingEnterprises.value && !enterprises.value.length) return '企业账户 · 加载中'
  if (enterpriseListError.value) return '企业账户'
  return selectedEnterprise.value ? `企业账户 · ${selectedEnterprise.value.name}` : '企业账户 · 开通企业'
})
const currentProductSummary = computed(() => {
  const catalog = pricing.value
  if (!catalog) return ''
  if (purchaseScope.value === 'personal') {
    return personalProduct.value === 'reviewer_month'
      ? `审查员月度会员 · ${number(catalog.reviewer_month.credits)} 积分 / ${money(catalog.reviewer_month.price_fen)}`
      : `积分充值包 · ${number(catalog.credit_pack.credits)} 积分 / ${money(catalog.credit_pack.price_fen)}`
  }
  if (selectedEnterprise.value) {
    return enterpriseProduct.value === 'enterprise_renew'
      ? '续费企业席位'
      : `企业积分充值包 · ${number(catalog.credit_pack.credits)} 积分 / ${money(catalog.credit_pack.price_fen)}`
  }
  return '创建企业并购买席位'
})
const currentQuantityTitle = computed(() => {
  if (purchaseScope.value === 'personal') return personalProduct.value === 'personal_credits' ? '充值包数量' : ''
  if (selectedEnterprise.value) return enterpriseProduct.value === 'enterprise_renew' ? '本次续费席位' : '积分充值包数量'
  return '首期席位数'
})
const currentQuantityLabel = computed(() => {
  if (purchaseScope.value === 'personal') {
    return personalProduct.value === 'personal_credits' ? `${quantity.value} 份` : ''
  }
  if (selectedEnterprise.value) {
    return enterpriseProduct.value === 'enterprise_renew'
      ? `${renewalSeatQuantity.value} 席`
      : `${quantity.value} 份`
  }
  return `${quantity.value} 席`
})
const currentProductNote = computed(() => {
  const catalog = pricing.value
  if (!catalog) return ''
  if (purchaseScope.value === 'personal') {
    return personalProduct.value === 'reviewer_month'
      ? '会员权益按自然月周期发放。已有永久审查员权益不会因购买订单而重复升级。'
      : ''
  }
  if (selectedEnterprise.value) {
    return enterpriseProduct.value === 'enterprise_renew'
      ? '续费周期开始时应用新席位数。缩减席位会保留现有成员。'
      : ''
  }
  return `每席位每周期含 ${number(catalog.enterprise_seat_month.credits)} 积分${onlinePaymentOptions.value.length ? `，价格 ${money(catalog.enterprise_seat_month.price_fen)}/席位` : ''}`
})
const purchaseSummaryAria = computed(() => [
  currentAccountLabel.value,
  currentProductSummary.value,
  currentQuantityLabel.value,
].filter(Boolean).join('，'))

const optionsDialogVisible = ref(false)
const draftEnterpriseNameTouched = ref(false)
const optionsDraft = reactive<{
  scope: PurchaseScope
  enterpriseId: number | null
  personalProduct: 'personal_credits' | 'reviewer_month'
  enterpriseProduct: 'enterprise_renew' | 'enterprise_credits'
  personalQuantity: number
  enterpriseCreditsQuantity: number
  editedRenewalSeats: number | null
  enterpriseName: string
  createSeats: number
}>({
  scope: entryScope.value,
  enterpriseId: null,
  personalProduct: 'personal_credits',
  enterpriseProduct: 'enterprise_renew',
  personalQuantity: 1,
  enterpriseCreditsQuantity: 1,
  editedRenewalSeats: null,
  enterpriseName: '',
  createSeats: 1,
})

function validRangeInt(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min && value <= max
}

function defaultSeatsFor(enterprise: Enterprise | null): number {
  const seats = enterprise?.seat_limit
  return typeof seats === 'number' && Number.isSafeInteger(seats) && seats >= 1 && seats <= 10_000 ? seats : 1
}

const draftSelectedEnterprise = computed(() =>
  optionsDraft.scope === 'enterprise'
    ? managedEnterprises.value.find(item => item.id === optionsDraft.enterpriseId) ?? null
    : null,
)
const draftEnterpriseUnavailable = computed(() => optionsDraft.enterpriseId !== null && !draftSelectedEnterprise.value)
const draftRenewalSeats = computed({
  get: () => optionsDraft.editedRenewalSeats ?? defaultSeatsFor(draftSelectedEnterprise.value),
  set: (value: number) => { optionsDraft.editedRenewalSeats = value },
})
const draftQuantityError = computed(() => {
  if (optionsDraft.scope === 'personal') {
    if (optionsDraft.personalProduct === 'personal_credits' && !validRangeInt(optionsDraft.personalQuantity, 1, 100)) {
      return '请输入 1 到 100 的整数份数。'
    }
    return ''
  }
  if ((loadingEnterprises.value && !enterprises.value.length) || enterpriseListError.value) return ''
  if (draftSelectedEnterprise.value) {
    if (optionsDraft.enterpriseProduct === 'enterprise_renew') {
      return validRangeInt(draftRenewalSeats.value, 1, 10000) ? '' : '请输入 1 到 10,000 的整数席位数。'
    }
    return validRangeInt(optionsDraft.enterpriseCreditsQuantity, 1, 100) ? '' : '请输入 1 到 100 的整数份数。'
  }
  return validRangeInt(optionsDraft.createSeats, 1, 10000) ? '' : '请输入 1 到 10,000 的整数席位数。'
})
const draftEnterpriseNameError = computed(() => {
  if (optionsDraft.scope !== 'enterprise' || (loadingEnterprises.value && !enterprises.value.length)
    || enterpriseListError.value || draftSelectedEnterprise.value) return ''
  return draftEnterpriseNameTouched.value && !optionsDraft.enterpriseName.trim() ? '请填写公司名称。' : ''
})
const draftPayableFen = computed<number | null>(() => {
  const catalog = pricing.value
  if (!catalog) return null
  if (optionsDraft.scope === 'personal') {
    if (optionsDraft.personalProduct === 'reviewer_month') return catalog.reviewer_month.price_fen
    return validRangeInt(optionsDraft.personalQuantity, 1, 100)
      ? catalog.credit_pack.price_fen * optionsDraft.personalQuantity
      : null
  }
  if ((loadingEnterprises.value && !enterprises.value.length) || enterpriseListError.value || draftEnterpriseUnavailable.value) return null
  if (draftSelectedEnterprise.value) {
    if (optionsDraft.enterpriseProduct === 'enterprise_renew') {
      return validRangeInt(draftRenewalSeats.value, 1, 10000)
        ? catalog.enterprise_seat_month.price_fen * draftRenewalSeats.value
        : null
    }
    return validRangeInt(optionsDraft.enterpriseCreditsQuantity, 1, 100)
      ? catalog.credit_pack.price_fen * optionsDraft.enterpriseCreditsQuantity
      : null
  }
  return validRangeInt(optionsDraft.createSeats, 1, 10000)
    ? catalog.enterprise_seat_month.price_fen * optionsDraft.createSeats
    : null
})
const canApplyOptions = computed(() => {
  if (!pricing.value || creating.value || savingRenewal.value || checkingPrice.value) return false
  if (optionsDraft.scope === 'personal') {
    return optionsDraft.personalProduct === 'reviewer_month' || validRangeInt(optionsDraft.personalQuantity, 1, 100)
  }
  if (loadingEnterprises.value || enterpriseListError.value || draftEnterpriseUnavailable.value) return false
  if (managedEnterprises.value.length > 0) {
    if (!draftSelectedEnterprise.value) return false
    return optionsDraft.enterpriseProduct === 'enterprise_renew'
      ? validRangeInt(draftRenewalSeats.value, 1, 10000)
      : validRangeInt(optionsDraft.enterpriseCreditsQuantity, 1, 100)
  }
  return Boolean(optionsDraft.enterpriseName.trim()) && validRangeInt(optionsDraft.createSeats, 1, 10000)
})
const paymentOptions = [
  { value: 'alipay' as const, label: '支付宝' },
  { value: 'wechat' as const, label: '微信支付' },
]
const onlinePaymentOptions = computed(() => pricing.value?.sales_enabled
  ? paymentOptions.filter(option => pricing.value?.channels[option.value])
  : [])
function walletSubscriptionFor(intent: CheckoutIntent | null): WalletSubscription | null {
  if (intent?.product === 'reviewer_month') return { product: 'reviewer_month', quantity: 1 }
  if (intent?.product === 'enterprise_create' && intent.enterprise_name) {
    return { product: 'enterprise_create', quantity: intent.quantity, enterprise_name: intent.enterprise_name }
  }
  if (intent?.product === 'enterprise_renew' && intent.enterprise_id) {
    return { product: 'enterprise_renew', quantity: intent.quantity, enterprise_id: intent.enterprise_id }
  }
  return null
}
const checkoutWalletSubscription = computed(() => walletSubscriptionFor(checkoutIntent.value))
const checkoutPaymentOptions = computed(() => checkoutWalletSubscription.value
  ? [...onlinePaymentOptions.value, { value: 'wallet' as const, label: '积分余额' }]
  : onlinePaymentOptions.value)
const walletAmount = computed(() => walletAttempt.value?.expected_amount_milli ?? walletQuote.value?.amount_milli)
const walletBalanceInsufficient = computed(() => Boolean(walletQuote.value && walletAmount.value !== undefined
  && !walletAttempt.value && walletQuote.value.available_milli < walletAmount.value))
const walletCheckoutLabel = computed(() => {
  if (creating.value) return '正在核对支付…'
  return walletAttempt.value ? '恢复上次支付' : '确认扣除积分'
})
const canConfirmCheckout = computed(() => {
  if (!checkoutIntent.value || !canPurchase.value || checkingPrice.value) return false
  if (paymentChannel.value === 'wallet') {
    if (!checkoutWalletSubscription.value) return false
    if (walletAttempt.value) return true
    return Boolean(!walletQuoting.value && walletQuote.value && !walletBalanceInsufficient.value)
  }
  return Boolean(pricing.value?.pricing_version && onlinePaymentOptions.value.some(option => option.value === paymentChannel.value))
})
const checkoutRenewalEnterpriseName = computed(() => managedEnterprises.value
  .find(item => item.id === renewalDialog.value?.enterpriseId)?.name ?? '')
const renewalMaxMilli = computed(() => {
  if (!/^\d+(?:\.\d{1,3})?$/.test(renewalLimit.value)) return null
  const amount = Math.round(Number(renewalLimit.value) * 1000)
  return Number.isSafeInteger(amount) && amount > 0 ? amount : null
})
const canSaveRenewal = computed(() => Boolean(renewalSettings.value && !loadingRenewal.value && !savingRenewal.value && !renewalNeedsRead.value
  && (renewalEnabled.value
    ? (Number.isSafeInteger(renewalQuantity.value) && renewalQuantity.value >= 1
      && renewalQuantity.value <= 10_000 && renewalMaxMilli.value !== null)
    : renewalSettings.value.enabled)))
function amountForPricing(intent: CheckoutIntent, catalog: BillingPricing): number {
  if (intent.product === 'personal_credits' || intent.product === 'enterprise_credits') {
    return catalog.credit_pack.price_fen * intent.quantity
  }
  if (intent.product === 'reviewer_month') return catalog.reviewer_month.price_fen
  return catalog.enterprise_seat_month.price_fen * intent.quantity
}
const checkoutAmountFen = computed(() => (
  checkoutIntent.value && pricing.value ? amountForPricing(checkoutIntent.value, pricing.value) : 0
))
function canCancelOrder(order: DisplayOrder) {
  return canUseOrderActions(order) && order.channel !== 'wallet' && !['paid', 'refunded', 'cancelled'].includes(order.status)
}

const number = (value: number) => new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 3 }).format(value)
const money = (fen: number) => `¥${(fen / 100).toFixed(2)}`
const points = (milli: number) => `${number(milli / 1000)} 积分`
const modelRateReferenceRows = computed(() => {
  const current = pricing.value
  if (!current?.billable_models?.length) return []
  const yuanPerCredit = current.credit_pack.credits > 0
    ? (current.credit_pack.price_fen / 100) / current.credit_pack.credits
    : 0.004
  return current.billable_models
    .map((model) => {
      const rate = current.model_milli_per_token[model]
      if (!rate) return null
      const inputCreditsPerMillion = rate.input * 1000
      const outputCreditsPerMillion = rate.output * 1000
      return {
        model,
        inputCreditsPerMillion,
        outputCreditsPerMillion,
        inputYuanPerMillion: (inputCreditsPerMillion * yuanPerCredit).toFixed(2),
        outputYuanPerMillion: (outputCreditsPerMillion * yuanPerCredit).toFixed(2),
      }
    })
    .filter((row): row is NonNullable<typeof row> => Boolean(row))
})
function orderAmount(order: DisplayOrder, unit: 'symbol' | 'yuan' = 'symbol') {
  if (order.channel !== 'wallet') return formatBillingCash(order.amount_fen, unit) ?? '—'
  const amount = formatBillingCredits(order.amount_milli)
  return amount === null ? '—' : amount + ' 积分'
}
const dateTime = (value: string) => new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })
const subscriptionDateTime = (value: string) => dateTime(/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) ? value : `${value}Z`)
const isEnterpriseSeatOrder = (product: BillingOrder['product']) => product === 'enterprise_create' || product === 'enterprise_renew'
const productName = (product: BillingOrder['product']) => ({
  personal_credits: '个人积分充值', reviewer_month: '个人审查员月度会员', enterprise_credits: '企业积分充值',
  enterprise_create: '创建企业并购买席位', enterprise_renew: '企业席位续费',
}[product] || product)
const orderStatus = (order: DisplayOrder) => {
  if (order.status === 'paid') return '已支付'
  if (order.status === 'refunded') return '已退款'
  if (order.status === 'cancelled') return '已关闭'
  if (order.payment_status === 'unknown') return '支付结果待确认'
  if (order.payment_status === 'ready') return '等待支付'
  return '处理中'
}
const refundStatus = (status: string) => ({ requested: '待审核', manual_review: '人工审核中', approved: '已批准待渠道处理',
  processing: '渠道处理中', unknown: '退款结果待确认', failed: '退款失败', succeeded: '已退款', rejected: '已拒绝' }[status] || status)

const checkoutTotalLabel = computed(() =>
  paymentChannel.value === 'wallet' ? (walletAttempt.value ? '原应付积分' : '应付积分') : '应付金额')
const checkoutTotal = computed(() => {
  if (paymentChannel.value === 'wallet') return walletAmount.value === undefined ? '待报价' : points(walletAmount.value)
  return formatBillingCash(checkoutAmountFen.value, 'yuan') ?? '—'
})
const paymentDialogStatus = computed(() => {
  if (checkoutIntent.value) {
    if (checkingPrice.value) return '正在核对价格…'
    if (creating.value) return paymentChannel.value === 'wallet' ? '正在核对支付…' : '正在创建订单…'
    // The visible quote feedback already displays the interim state.
    if (walletQuoting.value) return ''
    if (pricingError.value || walletError.value || orderError.value) return ''
    if (paymentChannel.value === 'wallet' && walletBalanceInsufficient.value) return '积分余额不足。'
    // The opening dialog summary already includes the initial cash amount.
    if (paymentChannel.value !== 'wallet' && !checkoutChannelChanged.value) return ''
    return `${checkoutTotalLabel.value} ${checkoutTotal.value}`
  }
  if (renewalDialog.value) {
    if (loadingRenewal.value) return ''
    if (savingRenewal.value) return '正在保存续费设置…'
    if (renewalSaved.value) return renewalSettings.value?.enabled ? '已授权自动续费。' : '已关闭自动续费。'
    if (!renewalError.value && announceRenewalRead.value) return '续费设置已读取。'
    return ''
  }
  if (paymentDialog.value?.kind !== 'order') return ''
  if (orderActivity.value) return {
    load: '正在加载订单…',
    refresh: '正在查询订单状态…',
    cancel: '正在关闭订单…',
    refund: '正在提交退款申请…',
  }[orderActivity.value]
  const order = shownOrder.value
  if (!order || orderError.value) return ''
  if (paymentCopyFeedback.value === 'copied') return '支付链接已复制。'
  if (paymentCopyFeedback.value === 'manual') return '剪贴板暂不可用。'
  if (activeRefund.value && canUseOrderActions(order)) return `退款状态 ${refundStatus(activeRefund.value.status)}`
  return `订单状态 ${orderStatus(order)}`
})

function freshRequestId() {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, item => item.toString(16).padStart(2, '0')).join('')
}
function readLegacyRequestId(key: string, fingerprint: string, allowCashQuote = false) {
  const raw = sessionStorage.getItem(key)
  if (!raw) return null
  try {
    const saved = JSON.parse(raw) as { id?: unknown; fingerprint?: unknown } | null
    if (!saved || typeof saved.id !== 'string' || !saved.id || typeof saved.fingerprint !== 'string') return null
    if (saved.fingerprint === fingerprint) return saved.id
    if (!allowCashQuote) return null
    const { expected_pricing_version, expected_amount_fen, ...intent } = JSON.parse(saved.fingerprint)
    return typeof expected_pricing_version === 'string' && Number.isSafeInteger(expected_amount_fen)
      && JSON.stringify(intent) === fingerprint ? saved.id : null
  } catch {
    return null
  }
}

function requestIdFor(input: Record<string, unknown>, legacyCashInput?: Record<string, unknown>) {
  const fingerprint = JSON.stringify(input)
  const legacyKey = `prism:billing-order-request:${currentUserId.value}`
  const key = `${legacyKey}:${fingerprint}`
  const remembered = pendingOrderKeys.get(key)
  if (remembered) return remembered
  let id: string | null = null
  let legacyCashKey: string | null = null
  let legacyScopedId: string | null = null
  let legacyAccountId: string | null = null
  try {
    id = sessionStorage.getItem(key) || readLegacyRequestId(legacyKey, fingerprint)
    if (!id && legacyCashInput) {
      legacyCashKey = legacyKey + ':' + JSON.stringify(legacyCashInput)
      legacyScopedId = sessionStorage.getItem(legacyCashKey)
      legacyAccountId = readLegacyRequestId(legacyKey, fingerprint, true)
      id = legacyScopedId || legacyAccountId
    }
  } catch {
    pendingOrderStorageUnavailable = true
  }
  if (!id || legacyCashKey) {
    id ??= freshRequestId()
    try {
      sessionStorage.setItem(key, id)
      if (legacyCashKey && legacyScopedId === id) sessionStorage.removeItem(legacyCashKey)
      if (legacyAccountId === id) sessionStorage.removeItem(legacyKey)
    } catch { pendingOrderStorageUnavailable = true }
  }
  pendingOrderKeys.set(key, id)
  return id
}

function clearRequestId(input: Record<string, unknown>) {
  const fingerprint = JSON.stringify(input)
  const legacyKey = `prism:billing-order-request:${currentUserId.value}`
  const key = `${legacyKey}:${fingerprint}`
  pendingOrderKeys.delete(key)
  try {
    sessionStorage.removeItem(key)
    if (readLegacyRequestId(legacyKey, fingerprint)) sessionStorage.removeItem(legacyKey)
  } catch { /* 页面内的请求记录仍可继续。 */ }
}

function resetOrderHistory(history: OrderHistoryState) {
  history.pending?.abort()
  history.pending = null
  history.loading = false
  history.items = []
  history.cursor = null
  history.error = ''
}

function loadEarlierOrders(history: OrderHistoryState, enterpriseId: number | null, event: MouseEvent) {
  const button = event.currentTarget
  if (button instanceof HTMLButtonElement) void loadOrderHistory(history, enterpriseId, generation, button)
}

async function loadOrderHistory(
  history: OrderHistoryState, enterpriseId: number | null, current: number, trigger?: HTMLButtonElement,
) {
  const account = currentUserId.value, token = getToken()
  const scopeIsCurrent = () => current === generation && account === currentUserId.value && token === getToken()
    && (enterpriseId === null || enterpriseId === selectedEnterpriseId.value)
  if (!account || !scopeIsCurrent() || (trigger && (!history.cursor || history.pending))) return
  const beforeId = trigger ? history.cursor : null
  history.pending?.abort()
  const pending = new AbortController()
  history.pending = pending
  history.loading = true
  history.error = ''
  const isCurrent = () => history.pending === pending && scopeIsCurrent()
  try {
    const page = await getBillingOrderHistory(enterpriseId, beforeId, token, pending.signal)
    if (!isCurrent()) return
    const seen = new Set<string>()
    const previousCount = history.items.length
    const items = trigger ? [...history.items, ...page.items] : page.items
    history.items = items.filter(item => {
      if (seen.has(item.order_no)) return false
      seen.add(item.order_no)
      return true
    })
    history.cursor = page.next_before_id === beforeId ? null : page.next_before_id
    if (trigger && !history.cursor && document.activeElement === trigger) {
      const panel = trigger.closest('.orders-panel')
      history.loading = false
      await nextTick()
      if (!isCurrent() || !panel?.isConnected || document.activeElement !== document.body) return
      const nextAction = Array.from(panel.querySelectorAll('tbody tr')).slice(previousCount)
        .map(row => row.querySelector<HTMLButtonElement>('button')).find(Boolean)
        ?? panel.querySelector<HTMLButtonElement>('.section-head button')
      nextAction?.focus({ preventScroll: true })
    }
  } catch (error) {
    if (!isCurrent()) return
    const code = billingErrorCode(error)
    if (code === 401 || code === 403 || code === 404) {
      history.items = []
      history.cursor = null
    }
    history.error = enterpriseId === null ? '订单列表加载失败，请刷新订单重试。' : '企业订单加载失败，请检查企业权限后重试。'
  } finally {
    if (history.pending === pending) {
      history.pending = null
      history.loading = false
    }
  }
}

function loadOrders(current = generation) {
  return loadOrderHistory(personalHistory, null, current)
}

function loadEnterpriseOrders(id: number, current = generation) {
  return loadOrderHistory(enterpriseHistory, id, current)
}

function resetOptionsDraft() {
  draftEnterpriseNameTouched.value = false
  optionsDraft.scope = purchaseScope.value
  optionsDraft.enterpriseId = selectedEnterpriseId.value ?? managedEnterprises.value[0]?.id ?? null
  optionsDraft.personalProduct = 'personal_credits'
  optionsDraft.enterpriseProduct = 'enterprise_renew'
  optionsDraft.personalQuantity = 1
  optionsDraft.enterpriseCreditsQuantity = 1
  optionsDraft.editedRenewalSeats = null
  optionsDraft.enterpriseName = ''
  optionsDraft.createSeats = 1
}

function syncDraftFromApplied() {
  draftEnterpriseNameTouched.value = false
  optionsDraft.scope = purchaseScope.value
  optionsDraft.enterpriseId = selectedEnterpriseId.value ?? managedEnterprises.value[0]?.id ?? null
  optionsDraft.personalProduct = personalProduct.value
  optionsDraft.enterpriseProduct = enterpriseProduct.value
  optionsDraft.personalQuantity = purchaseScope.value === 'personal' && personalProduct.value === 'personal_credits'
    ? quantity.value : 1
  optionsDraft.enterpriseCreditsQuantity = purchaseScope.value === 'enterprise'
    && selectedEnterprise.value && enterpriseProduct.value === 'enterprise_credits'
    ? quantity.value : 1
  optionsDraft.editedRenewalSeats = editedRenewalSeats.value
  optionsDraft.enterpriseName = enterpriseName.value
  optionsDraft.createSeats = purchaseScope.value === 'enterprise' && !selectedEnterprise.value
    ? quantity.value : 1
}

function openOptionsDialog() {
  if (!currentUserId.value || !pricing.value || creating.value || savingRenewal.value
    || checkingPrice.value || paymentDialogVisible.value) return
  syncDraftFromApplied()
  optionsDialogVisible.value = true
}

function closeOptionsDialog() {
  optionsDialogVisible.value = false
  resetOptionsDraft()
}

function handleDraftScopeChange() {
  draftEnterpriseNameTouched.value = false
  optionsDraft.editedRenewalSeats = null
  if (optionsDraft.scope === 'enterprise' && optionsDraft.enterpriseId === null) {
    optionsDraft.enterpriseId = selectedEnterpriseId.value ?? managedEnterprises.value[0]?.id ?? null
  }
}

function selectDraftEnterprise(event: Event) {
  const id = Number((event.target as HTMLSelectElement).value)
  if (!managedEnterprises.value.some(item => item.id === id) || optionsDraft.enterpriseId === id) return
  optionsDraft.enterpriseId = id
  optionsDraft.editedRenewalSeats = null
  optionsDraft.enterpriseCreditsQuantity = 1
}

function applyOptions() {
  if (!optionsDialogVisible.value || !canApplyOptions.value) return
  const nextScope = optionsDraft.scope
  const nextEnterprise = nextScope === 'enterprise' ? draftSelectedEnterprise.value : null
  const nextPersonalProduct = optionsDraft.personalProduct
  const nextEnterpriseProduct = optionsDraft.enterpriseProduct
  const nextPersonalQuantity = optionsDraft.personalQuantity
  const nextEnterpriseCreditsQuantity = optionsDraft.enterpriseCreditsQuantity
  const nextEditedRenewalSeats = optionsDraft.editedRenewalSeats
  const nextEnterpriseName = optionsDraft.enterpriseName.trim()
  const nextCreateSeats = optionsDraft.createSeats

  if (nextScope === 'personal') {
    purchaseScope.value = 'personal'
    personalProduct.value = nextPersonalProduct
    quantity.value = nextPersonalProduct === 'personal_credits' ? nextPersonalQuantity : 1
  } else if (nextEnterprise) {
    pendingEnterpriseLink = null
    enterpriseLinkUnavailable.value = false
    purchaseScope.value = 'enterprise'
    selectedEnterpriseId.value = nextEnterprise.id
    enterpriseProduct.value = nextEnterpriseProduct
    editedRenewalSeats.value = nextEnterpriseProduct === 'enterprise_renew' ? nextEditedRenewalSeats : null
    if (nextEnterpriseProduct === 'enterprise_credits') quantity.value = nextEnterpriseCreditsQuantity
  } else {
    purchaseScope.value = 'enterprise'
    selectedEnterpriseId.value = null
    enterpriseName.value = nextEnterpriseName
    quantity.value = nextCreateSeats
    editedRenewalSeats.value = null
  }
  optionsDialogVisible.value = false
}

function submitOptionsForm() {
  draftEnterpriseNameTouched.value = true
  applyOptions()
}

function quickSelectScope(nextScope: PurchaseScope) {
  if (creating.value || savingRenewal.value || checkingPrice.value || paymentDialogVisible.value) return
  purchaseScope.value = nextScope
  if (nextScope === 'enterprise' && !enterprises.value.length && !loadingEnterprises.value) {
    void loadEnterprises()
  }
}

function createCurrentOrder() {
  if (purchaseScope.value === 'personal') createPersonalOrder()
  else createEnterpriseOrder()
}

function refreshEnterpriseOrders() {
  if (selectedEnterpriseId.value) void loadEnterpriseOrders(selectedEnterpriseId.value)
}
async function loadEnterprises(current = generation, paidEnterpriseId: number | null = null) {
  const account = currentUserId.value
  if (!account || current !== generation) return
  if (paidEnterpriseId) pendingPaidEnterprise = paidEnterpriseId
  const request = ++enterprisesGeneration, token = getToken()
  const isCurrent = () => request === enterprisesGeneration && current === generation
    && account === currentUserId.value && token === getToken()
  loadingEnterprises.value = true; enterpriseListError.value = ''
  try {
    const result = await listMyEnterprises(token)
    if (!isCurrent()) return
    enterprises.value = result
    workspace.setEnterpriseMembership(result.length > 0)
    const managed = managedEnterprises.value
    if (pendingEnterpriseLink !== null) {
      enterpriseLinkUnavailable.value = !managed.some(item => item.id === pendingEnterpriseLink)
    }
    const nextEnterpriseId = [pendingPaidEnterprise, pendingEnterpriseLink, selectedEnterpriseId.value]
      .find(id => managed.some(item => item.id === id)) ?? managed[0]?.id ?? null
    pendingPaidEnterprise = null
    pendingEnterpriseLink = null
    if (selectedEnterpriseId.value !== nextEnterpriseId) selectedEnterpriseId.value = nextEnterpriseId
    if (optionsDialogVisible.value && optionsDraft.enterpriseId === null && nextEnterpriseId !== null) {
      optionsDraft.enterpriseId = nextEnterpriseId
      optionsDraft.editedRenewalSeats = null
      optionsDraft.enterpriseName = ''
      optionsDraft.createSeats = 1
      draftEnterpriseNameTouched.value = false
    }
  } catch (error) {
    if (isCurrent()) {
      if (billingErrorCode(error) === 403) {
        enterprises.value = []
        selectedEnterpriseId.value = null
      }
      enterpriseListError.value = '企业列表加载失败。'
    }
  } finally { if (isCurrent()) loadingEnterprises.value = false }
}

async function load(paidEnterpriseId: number | null = null) {
  const current = generation, request = ++pageGeneration
  const account = currentUserId.value, token = getToken()
  if (!account) return
  const isCurrent = () => request === pageGeneration && current === generation
    && account === currentUserId.value && token === getToken()
  loading.value = true
  loadingPricing.value = true
  orderError.value = ''
  const auxiliary = Promise.all([loadOrders(current), loadEnterprises(current, paidEnterpriseId)])
  const prices = getBillingPricing()
    .then(data => {
      if (!isCurrent()) return
      pricing.value = data
      pricingError.value = ''
    })
    .catch(() => {
      if (isCurrent()) pricingError.value = '商品价格加载失败，请刷新后再购买。'
    })
    .finally(() => { if (isCurrent()) loadingPricing.value = false })
  const balance = getBillingWallet().then(data => {
    if (!isCurrent()) return
    wallet.value = data
    walletReadFailed.value = false
  }).catch(() => { if (isCurrent()) walletReadFailed.value = true })
  const membership = getBillingEntitlement().then(data => {
    if (!isCurrent()) return
    entitlement.value = data
    entitlementReadFailed.value = false
  }).catch(() => { if (isCurrent()) entitlementReadFailed.value = true })
  await Promise.all([prices, balance, membership])
  if (isCurrent()) loading.value = false
  await auxiliary
}

function capturePaymentScope() {
  const current = generation, dialog = checkoutGeneration, account = currentUserId.value, token = getToken()
  return {
    token,
    isCurrent: () => current === generation && dialog === checkoutGeneration
      && account === currentUserId.value && token === getToken(),
  }
}

function walletAttemptStorageKey(input: WalletSubscription) {
  return `prism:billing-wallet-attempt:${currentUserId.value}:${JSON.stringify(input)}`
}

function readWalletAttempt(input: WalletSubscription) {
  const key = walletAttemptStorageKey(input)
  const remembered = pendingWalletAttempts.get(key)
  if (remembered) return remembered
  try {
    const raw = sessionStorage.getItem(key)
    const saved = raw ? JSON.parse(raw) as Partial<WalletPurchaseAttempt> | null : null
    if (saved && typeof saved.client_request_id === 'string' && saved.client_request_id.length > 0
      && saved.client_request_id.length <= 80 && typeof saved.expected_pricing_version === 'string'
      && saved.expected_pricing_version.length > 0 && saved.expected_pricing_version.length <= 64
      && typeof saved.expected_amount_milli === 'number' && Number.isSafeInteger(saved.expected_amount_milli)
      && saved.expected_amount_milli > 0) {
      const attempt: WalletPurchaseAttempt = {
        client_request_id: saved.client_request_id,
        expected_pricing_version: saved.expected_pricing_version,
        expected_amount_milli: saved.expected_amount_milli,
      }
      pendingWalletAttempts.set(key, attempt)
      return attempt
    }
  } catch { /* 损坏或无法读取的存储不影响当前页面。 */ }
  return null
}

function saveWalletAttempt(input: WalletSubscription, attempt: WalletPurchaseAttempt | null) {
  const key = walletAttemptStorageKey(input)
  if (attempt) pendingWalletAttempts.set(key, attempt)
  else pendingWalletAttempts.delete(key)
  try {
    if (attempt) sessionStorage.setItem(key, JSON.stringify(attempt))
    else sessionStorage.removeItem(key)
  } catch { pendingOrderStorageUnavailable = true }
}

function resetWalletQuote() {
  walletQuoteGeneration++
  walletAttempt.value = null
  walletQuote.value = null
  walletQuoting.value = false
  walletError.value = ''
}

async function loadWalletQuote() {
  const input = checkoutWalletSubscription.value
  if (!input || paymentChannel.value !== 'wallet') return
  const scope = capturePaymentScope()
  const request = ++walletQuoteGeneration
  const isCurrent = () => scope.isCurrent() && request === walletQuoteGeneration && paymentChannel.value === 'wallet'
  walletAttempt.value = readWalletAttempt(input)
  walletQuote.value = null
  walletError.value = ''
  walletQuoting.value = true
  try {
    const quote = await quoteWalletSubscription(input, scope.token)
    if (!isCurrent()) return
    if (!quote?.pricing_version || quote.product !== input.product || quote.quantity !== input.quantity
      || (quote.enterprise_id ?? null) !== (input.enterprise_id ?? null)
      || (quote.enterprise_name ?? null) !== (input.enterprise_name ?? null)
      || !Number.isSafeInteger(quote.amount_milli) || quote.amount_milli <= 0
      || !Number.isSafeInteger(quote.available_milli)) {
      if (!walletAttempt.value) walletError.value = '积分报价无法确认，请重新报价。'
      return
    }
    walletQuote.value = quote
  } catch (error) {
    if (!isCurrent()) return
    if (billingErrorCode(error) === 403) {
      walletAttempt.value = null
      walletError.value = '当前账户无权使用此积分余额。'
    } else if (!walletAttempt.value) {
      walletError.value = '积分报价获取失败，请重新报价。'
    }
  } finally {
    if (isCurrent()) walletQuoting.value = false
  }
}

async function confirmWalletCheckout() {
  const input = checkoutWalletSubscription.value, quote = walletQuote.value
  if (!input || paymentChannel.value !== 'wallet' || !canConfirmCheckout.value) return
  const fingerprint = { ...input, channel: 'wallet' }
  let attempt = walletAttempt.value
  if (!attempt) {
    if (!quote) return
    attempt = {
      client_request_id: requestIdFor(fingerprint),
      expected_pricing_version: quote.pricing_version,
      expected_amount_milli: quote.amount_milli,
    }
    saveWalletAttempt(input, attempt)
    walletAttempt.value = attempt
  }
  const scope = capturePaymentScope()
  const request = ++orderGeneration
  const isCurrent = () => scope.isCurrent() && request === orderGeneration
  const current = generation
  creating.value = true
  walletError.value = ''
  try {
    const receipt = await buyWalletSubscription({ ...input, ...attempt }, scope.token)
    if (!isCurrent()) return
    saveWalletAttempt(input, null)
    clearRequestId(fingerprint)
    await setActiveOrder(receipt, request)
    if (!isCurrent()) return
    paymentDialog.value = { kind: 'order', orderNo: receipt.order_no, enterpriseId: receipt.enterprise_id ?? null, loaded: true }
    creating.value = false
    if (input.product === 'enterprise_create') {
      await load(paidNewEnterpriseId(receipt))
      return
    }
    void loadOrders(current)
    if (input.enterprise_id) {
      const [nextWallet] = await Promise.all([
        getEnterpriseBillingWallet(input.enterprise_id).catch(() => null),
        input.product === 'enterprise_renew' ? loadEnterprises(current) : Promise.resolve(),
      ])
      if (!isCurrent() || selectedEnterpriseId.value !== input.enterprise_id) return
      if (nextWallet) enterpriseWallet.value = nextWallet
      await loadEnterpriseOrders(input.enterprise_id, current)
    } else {
      const [nextWallet, nextEntitlement] = await Promise.all([
        getBillingWallet().catch(() => null), getBillingEntitlement().catch(() => null),
      ])
      if (!isCurrent()) return
      if (nextWallet) {
        wallet.value = nextWallet
        walletReadFailed.value = false
      }
      if (nextEntitlement) {
        entitlement.value = nextEntitlement
        entitlementReadFailed.value = false
      }
    }
  } catch (error) {
    if (!isCurrent()) return
    const code = billingErrorCode(error)
    if (code === 'PRICING_CHANGED' || code === 'INSUFFICIENT_BALANCE') {
      // 服务端先查旧订单，明确未扣款后才允许再次确认报价。
      saveWalletAttempt(input, null)
      await loadWalletQuote()
      if (!isCurrent() || !walletQuote.value) return
      walletError.value = code === 'PRICING_CHANGED'
        ? '积分报价已更新，请核对后再次确认。' : '积分余额不足，请核对可用余额。'
    } else if (code === 403) {
      walletAttempt.value = null
      walletQuote.value = null
      walletError.value = '当前账户无权使用此积分余额。'
    } else {
      walletError.value = pendingOrderStorageUnavailable
        ? '扣款结果待确认，请保留当前页面并恢复上次支付。'
        : '扣款结果待确认，可按原报价恢复。'
      void loadOrders(current)
    }
  } finally {
    if (isCurrent()) creating.value = false
  }
}

function openGrantHistory(enterprise?: Enterprise) {
  if (!currentUserId.value || creating.value || savingRenewal.value) return
  if (enterprise && (enterpriseListError.value || selectedEnterprise.value?.id !== enterprise.id)) return
  closeOptionsDialog()
  resetCheckout()
  orderGeneration++
  orderActivity.value = null
  orderError.value = ''
  paymentDialog.value = {
    kind: 'grant-history', enterpriseId: enterprise?.id ?? null,
    accountName: enterprise?.name ?? '个人钱包', scope: capturePaymentScope(),
  }
}

async function focusRenewalEntry() {
  const renewal = renewalDialog.value
  if (!renewal) return
  // Element Plus schedules its container focus after emitting open-auto-focus.
  await nextTick()
  await nextTick()
  if (renewalDialog.value !== renewal) return
  const exit = renewalExitButton.value
  if (exit && exit.closest('.el-dialog') === document.activeElement) exit.focus({ preventScroll: true })
}

function openAutoRenewal() {
  if (creating.value) return
  const enterpriseId = purchaseScope.value === 'enterprise' ? selectedEnterprise.value?.id : null
  if (enterpriseId === undefined) return
  closeOptionsDialog()
  resetCheckout()
  orderError.value = ''
  paymentDialog.value = { kind: 'renewal', enterpriseId }
  void loadAutoRenewal()
}

async function loadAutoRenewal() {
  const dialog = renewalDialog.value
  if (!dialog || loadingRenewal.value) return
  const scope = capturePaymentScope()
  const startedAt = performance.now()
  loadingRenewal.value = true
  announceRenewalRead.value = false
  renewalError.value = ''
  try {
    const settings = await getWalletAutoRenewal(dialog.enterpriseId, scope.token)
    if (!scope.isCurrent()) return
    const draft = dialog.draft
    const baseline = draft?.baseline
    const sameAuthorization = baseline && settings.enabled === baseline.enabled && settings.quantity === baseline.quantity
      && settings.max_amount_milli === baseline.max_amount_milli && settings.authorized_at === baseline.authorized_at
    renewalSettings.value = settings
    // Only acknowledge a noticeable wait. Fast reads are presented with the dialog.
    announceRenewalRead.value = performance.now() - startedAt >= renewalReadAnnouncementDelayMs
    renewalNeedsRead.value = false
    if (sameAuthorization && draft) {
      renewalEnabled.value = draft.enabled
      renewalQuantity.value = draft.quantity
      renewalLimit.value = draft.limit
    } else {
      renewalEnabled.value = settings.enabled
      renewalQuantity.value = dialog.enterpriseId ? settings.quantity ?? defaultEnterpriseSeats.value : 1
      renewalLimit.value = settings.max_amount_milli == null ? '' : String(settings.max_amount_milli / 1000)
      if (draft) renewalError.value = '自动续费授权已更新，请核对设置。'
    }
    dialog.draft = undefined
  } catch (error) {
    if (!scope.isCurrent()) return
    const code = billingErrorCode(error)
    if (code === 401 || code === 403 || code === 404) {
      dialog.draft = undefined
      renewalSettings.value = null
      renewalError.value = '当前账户无权管理此续费设置。'
    } else {
      renewalError.value = '续费授权读取失败，请重试。'
    }
  } finally {
    if (scope.isCurrent()) loadingRenewal.value = false
  }
}

function showRenewalOrder() {
  const dialog = renewalDialog.value
  const attempt = shownRenewalAttempt.value
  const settings = renewalSettings.value
  if (!dialog || !settings || !attempt?.order_no || !attempt.order_status || savingRenewal.value) return
  const { enabled, quantity, max_amount_milli, authorized_at } = settings
  const draft = {
    baseline: { enabled, quantity, max_amount_milli, authorized_at },
    enabled: renewalEnabled.value, quantity: renewalQuantity.value, limit: renewalLimit.value,
  }
  void selectOrder({ order_no: attempt.order_no, enterprise_id: dialog.enterpriseId }, false,
    { enterpriseId: dialog.enterpriseId, draft })
  void nextTick(() => renewalReturnButton.value?.focus())
}

function returnToRenewalSettings() {
  const source = renewalOrderSource.value
  if (!source) return
  orderGeneration++
  orderActivity.value = null
  orderError.value = ''
  refundReason.value = ''
  resetCheckout()
  paymentDialog.value = { kind: 'renewal', ...source }
  void loadAutoRenewal()
  void nextTick(() => renewalPanel.value?.focus())
}

async function saveAutoRenewal(event: MouseEvent) {
  const dialog = renewalDialog.value, cap = renewalMaxMilli.value
  if (!dialog || !canSaveRenewal.value) return
  const target = dialog.enterpriseId ? { enterprise_id: dialog.enterpriseId } : {}
  const input: WalletAutoRenewalUpdate = renewalEnabled.value && cap !== null
    ? { ...target, enabled: true, quantity: renewalQuantity.value, max_amount_milli: cap }
    : { ...target, enabled: false }
  const scope = capturePaymentScope()
  const submitButton = event.currentTarget
  let restoreFocus = false
  savingRenewal.value = true
  renewalError.value = ''
  try {
    const settings = await updateWalletAutoRenewal(input, scope.token)
    if (!scope.isCurrent()) return
    restoreFocus = document.activeElement === submitButton
    renewalSettings.value = settings
    renewalSaved.value = true
  } catch (error) {
    if (scope.isCurrent()) {
      renewalNeedsRead.value = true
      renewalError.value = billingErrorCode(error) === 403
        ? '当前账户无权修改此续费设置。' : '续费设置结果待确认，请重新读取。'
    }
  } finally {
    if (scope.isCurrent()) savingRenewal.value = false
  }
  if (!restoreFocus) return
  await nextTick()
  if (scope.isCurrent() && renewalDialog.value === dialog && document.activeElement === document.body) {
    renewalExitButton.value?.focus({ preventScroll: true })
  }
}

async function createOrder(input: Omit<Parameters<typeof createBillingOrder>[0], 'client_request_id'>, token: string | null) {
  if (!pricing.value?.sales_enabled || !pricing.value.channels[input.channel] || creating.value) return
  const orderRequest = ++orderGeneration
  creating.value = true; orderError.value = ''; activeRefund.value = undefined
  const account = currentUserId.value, current = generation
  const checkout = checkoutGeneration
  const {
    expected_pricing_version: _expectedPricingVersion, expected_amount_fen: _expectedAmountFen, ...fingerprint
  } = input
  const isCurrent = () => current === generation && account === currentUserId.value && token === getToken()
    && orderRequest === orderGeneration && checkout === checkoutGeneration
  try {
    const order = await createBillingOrder({ ...input, client_request_id: requestIdFor(fingerprint, input) }, token)
    if (!isCurrent()) return
    clearRequestId(fingerprint)
    await setActiveOrder(order, orderRequest)
    if (!isCurrent()) return
    creating.value = false
    paymentDialog.value = { kind: 'order', orderNo: order.order_no, enterpriseId: order.enterprise_id ?? null, loaded: true }
    const companyId = paidNewEnterpriseId(order)
    if (companyId) {
      await load(companyId)
      return
    }
    await loadOrders(current)
    if (input.enterprise_id) await loadEnterpriseOrders(input.enterprise_id, current)
  } catch (error) {
    if (isCurrent()) {
      if (billingErrorCode(error) === 'PRICING_CHANGED') {
        try {
          const latest = await getBillingPricing()
          if (!isCurrent() || !checkoutIntent.value) return
          pricing.value = latest
          checkoutPricingVersion.value = latest.pricing_version
          orderError.value = '价格已更新，已刷新金额，请核对后再次确认。'
        } catch {
          if (isCurrent()) orderError.value = '无法刷新当前价格，请刷新计费页后重试。'
        }
        return
      }
      orderError.value = pendingOrderStorageUnavailable
        ? '订单结果暂未确认。本页面相同购买会复用请求标识；刷新页面后请先查询订单，避免重复购买。'
        : '订单结果暂未确认。刷新订单列表并查询原请求，不要为同一购买重复新建订单。'
      await loadOrders(current)
    }
  } finally {
    if (current === generation && orderRequest === orderGeneration) creating.value = false
  }
}
function createPersonalOrder() {
  if (personalProduct.value === 'reviewer_month') {
    return void openCheckout({ product: 'reviewer_month', quantity: 1 })
  }
  if (!validQuantity.value) return
  return void openCheckout({ product: 'personal_credits', quantity: quantity.value })
}
function createEnterpriseOrder() {
  if (!validQuantity.value) return
  if (selectedEnterprise.value) {
    return void openCheckout({ product: enterpriseProduct.value, quantity: purchaseQuantity.value,
      enterprise_id: selectedEnterprise.value.id })
  }
  if (!enterpriseName.value.trim()) return
  return void openCheckout({ product: 'enterprise_create', quantity: quantity.value,
    enterprise_name: enterpriseName.value.trim() })
}
function resetCheckout() {
  checkoutGeneration++
  checkoutPricingVersion.value = null
  checkoutChannelChanged.value = false
  checkingPrice.value = false
  confirmingCancellation.value = false
  resetWalletQuote()
  renewalSettings.value = null
  loadingRenewal.value = false
  announceRenewalRead.value = false
  savingRenewal.value = false
  renewalSaved.value = false
  renewalNeedsRead.value = false
  renewalError.value = ''
}

function closePaymentDialog() {
  resetCheckout()
  paymentDialog.value = null
}

function beforePaymentDialogClose(done: () => void) {
  if (renewalOrderSource.value) returnToRenewalSettings()
  else done()
}

function openCheckout(intent: CheckoutIntent) {
  if (!pricing.value || !canPurchase.value || (!onlinePaymentOptions.value.length && !walletSubscriptionFor(intent))) return
  closeOptionsDialog()
  resetCheckout()
  orderGeneration++
  orderActivity.value = null
  refundReason.value = ''
  checkoutPricingVersion.value = pricing.value.pricing_version
  const walletInput = walletSubscriptionFor(intent)
  paymentChannel.value = walletInput && readWalletAttempt(walletInput)
    ? 'wallet' : onlinePaymentOptions.value[0]?.value ?? 'wallet'
  orderError.value = ''
  paymentDialog.value = { kind: 'checkout', intent }
}

async function confirmCheckout() {
  if (paymentChannel.value === 'wallet') {
    await confirmWalletCheckout()
    return
  }
  const channel = paymentChannel.value
  const intent = checkoutIntent.value
  const previewVersion = checkoutPricingVersion.value
  const previewAmount = checkoutAmountFen.value
  if (!intent || !previewVersion || !canConfirmCheckout.value) return
  const account = currentUserId.value
  const token = getToken()
  const current = generation
  const checkout = checkoutGeneration
  checkingPrice.value = true
  orderError.value = ''
  try {
    const latest = await getBillingPricing()
    if (checkout !== checkoutGeneration || !paymentDialogVisible.value
      || current !== generation || account !== currentUserId.value || token !== getToken()
      || checkoutIntent.value !== intent || paymentChannel.value !== channel) return
    const latestAmount = amountForPricing(intent, latest)
    pricing.value = latest
    if (!latest.sales_enabled || !latest.channels[channel]) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '当前支付渠道已不可用，请重新选择后再确认。'
      return
    }
    if (latest.pricing_version !== previewVersion || latestAmount !== previewAmount) {
      checkoutPricingVersion.value = latest.pricing_version
      orderError.value = '价格已更新，已刷新金额，请核对后再次确认。'
      return
    }
    void createOrder({ ...intent, channel,
      expected_pricing_version: latest.pricing_version, expected_amount_fen: latestAmount }, token)
  } catch {
    if (checkout === checkoutGeneration && paymentDialogVisible.value
      && current === generation && account === currentUserId.value && token === getToken()
      && checkoutIntent.value === intent) {
      orderError.value = '无法核对最新价格和支付渠道，请稍后重试。'
    }
  } finally {
    if (checkout === checkoutGeneration) checkingPrice.value = false
  }
}
function clearActiveOrder() {
  activeOrder.value = null
  activeRefund.value = undefined
  qrDataUrl.value = ''
  qrError.value = false
}

async function setActiveOrder(order: DisplayOrder, orderRequest: number) {
  const current = generation, account = currentUserId.value, token = getToken()
  let nextQr = '', nextQrError = false
  if (order.payment_code_url && canCancelOrder(order)) {
    try { nextQr = await QRCode.toDataURL(order.payment_code_url, { width: 240, margin: 2, errorCorrectionLevel: 'M' }) }
    catch { nextQrError = true }
  }
  if (current !== generation || account !== currentUserId.value || token !== getToken()
    || orderRequest !== orderGeneration) return
  activeRefund.value = undefined
  activeOrder.value = order; qrDataUrl.value = nextQr; qrError.value = nextQrError; orderError.value = ''
  if (hasRefundStatus(order)) {
    const refund = await getBillingRefundDecimal(order.order_no, token).catch(() => undefined)
    if (current === generation && account === currentUserId.value && token === getToken()
      && orderRequest === orderGeneration && activeOrder.value?.order_no === order.order_no) activeRefund.value = refund
  }
}
async function selectOrder(
  receipt: Pick<DisplayOrder, 'order_no' | 'enterprise_id' | 'detail_access'>,
  refreshPage = false,
  renewalSource?: RenewalSource,
) {
  if (creating.value || receipt.detail_access === 'unavailable') return
  closeOptionsDialog()
  const previous = paymentDialog.value
  const source = renewalSource ?? (previous?.kind === 'order' && previous.orderNo === receipt.order_no
    ? previous.renewalSource : undefined)
  resetCheckout()
  const current = ++orderGeneration
  const sameOrder = shownOrder.value?.order_no === receipt.order_no
  if (!sameOrder) refundReason.value = ''
  orderActivity.value = refreshPage ? 'refresh' : 'load'
  orderError.value = ''
  const selection: PaymentDialog = {
    kind: 'order', orderNo: receipt.order_no, enterpriseId: receipt.enterprise_id ?? null, loaded: sameOrder,
    receiptHint: receipt.detail_access === 'personal_receipt', renewalSource: source,
  }
  paymentDialog.value = selection
  const scope = capturePaymentScope()
  const isOpen = () => scope.isCurrent() && current === orderGeneration && paymentDialog.value?.kind === 'order'
    && paymentDialog.value.orderNo === selection.orderNo
  try {
    const order = await getBillingOrderDecimal(receipt.order_no, scope.token)
    if (!isOpen()) return
    if (order.order_no !== receipt.order_no) throw new Error('order number mismatch')
    if (order.detail_access === 'unavailable') {
      if (activeOrder.value?.order_no === selection.orderNo) clearActiveOrder()
      paymentDialog.value = { ...selection, loaded: false, renewalSource: source && { enterpriseId: source.enterpriseId } }
      orderError.value = '该订单暂不可查看。'
      return
    }
    await setActiveOrder(order, current)
    if (!isOpen()) return
    const enterpriseId = canUseOrderActions(order) ? order.enterprise_id ?? null : null
    paymentDialog.value = { ...selection, enterpriseId, loaded: true,
      renewalSource: source && (isPersonalReceipt(order) || enterpriseId !== source.enterpriseId
        ? { enterpriseId: source.enterpriseId } : source) }
    if (isPersonalReceipt(order)) return
    const companyId = paidNewEnterpriseId(order)
    if (refreshPage) await load(companyId)
    else if (companyId) await loadEnterprises(generation, companyId)
  } catch (error) {
    if (isOpen()) {
      const code = billingErrorCode(error)
      const denied = code === 401 || code === 403 || code === 404
      if (denied && activeOrder.value?.order_no === selection.orderNo) clearActiveOrder()
      paymentDialog.value = { ...selection, loaded: false,
        renewalSource: source && denied ? { enterpriseId: source.enterpriseId } : source }
      orderError.value = selection.receiptHint ? '付款收据加载失败。' : '订单详情加载失败。'
    }
  }
  finally { if (current === orderGeneration) orderActivity.value = null }
}
async function refreshActiveOrder() {
  const old = shownOrder.value
  if (!old || !canUseOrderActions(old) || orderLoading.value) return
  if (refundNeedsRead.value) {
    await selectOrder(old)
    return
  }
  if (old.channel === 'wallet') {
    await selectOrder(old, true)
    return
  }
  const current = ++orderGeneration
  const account = currentUserId.value, token = getToken(), accountGeneration = generation
  const isCurrent = () => current === orderGeneration && accountGeneration === generation
    && account === currentUserId.value && token === getToken()
  orderActivity.value = 'refresh'; orderError.value = ''
  try {
    const order = await refreshBillingOrder(old.order_no, token)
    if (!isCurrent()) return
    await setActiveOrder(order, current)
    if (!isCurrent()) return
    if (order.status === 'paid' && (order.product === 'enterprise_create' || order.product === 'enterprise_renew')) {
      await load(paidNewEnterpriseId(order))
    } else if (order.status === 'paid' && order.product === 'enterprise_credits' && order.enterprise_id) {
      const nextWallet = await getEnterpriseBillingWallet(order.enterprise_id).catch(() => null)
      if (!isCurrent() || selectedEnterpriseId.value !== order.enterprise_id) return
      enterpriseWallet.value = nextWallet
      await loadEnterpriseOrders(order.enterprise_id)
    } else {
      await loadOrders(generation)
    }
    if (order.status === 'paid' && order.product !== 'enterprise_credits'
      && order.product !== 'enterprise_create' && order.product !== 'enterprise_renew') {
      const nextWallet = await getBillingWallet().catch(() => null)
      if (!isCurrent()) return
      if (nextWallet) {
        wallet.value = nextWallet
        walletReadFailed.value = false
      }
      const nextEntitlement = await getBillingEntitlement().catch(() => null)
      if (!isCurrent()) return
      if (nextEntitlement) {
        entitlement.value = nextEntitlement
        entitlementReadFailed.value = false
      }
    }
  } catch {
    if (current === orderGeneration) orderError.value = '支付结果暂时无法确认；权益不会提前发放，请稍后再查。'
  } finally { if (current === orderGeneration) orderActivity.value = null }
}
async function cancelActiveOrder() {
  const order = shownOrder.value
  if (!order || !canCancelOrder(order) || orderLoading.value || !confirmingCancellation.value) return
  confirmingCancellation.value = false
  const current = generation, account = currentUserId.value, token = getToken()
  const orderRequest = ++orderGeneration
  orderActivity.value = 'cancel'; orderError.value = ''
  try {
    const result = await cancelBillingOrder(order.order_no, token)
    if (current !== generation || account !== currentUserId.value || token !== getToken()
      || orderRequest !== orderGeneration) return
    await setActiveOrder(result, orderRequest)
    await loadOrders(current)
    if (result.enterprise_id) await loadEnterpriseOrders(result.enterprise_id, current)
  } catch { if (current === generation && orderRequest === orderGeneration) orderError.value = '关闭结果尚未确认，请刷新订单状态。' }
  finally { if (current === generation && orderRequest === orderGeneration) orderActivity.value = null }
}
const refundAlreadyRequested = '该订单已有退款申请'
const refundConflictMessages = new Set([
  refundAlreadyRequested,
  '该钱包商品不支持退款',
  '只有已核验到账的订单可以申请退款',
  '只有已核验扣款的钱包会员订单可以退款',
  '该会员周期积分已使用，不能全额退还钱包积分',
  '存在未结算预占，暂不能审批退款',
  '企业仍有未结算或待核对的调用，暂不能退还钱包积分',
])

function refundConflictMessage(error: unknown) {
  const fault = error as { detail?: unknown; response?: { data?: { detail?: unknown } } } | null
  const detail = fault?.response?.data?.detail ?? fault?.detail
  if (typeof detail === 'string' && refundConflictMessages.has(detail)) return detail
  if (billingErrorCode(error) === 409) return '该订单当前不符合退款条件，请检查权益是否已使用或被预占。'
  return null
}

async function submitRefund() {
  const order = shownOrder.value, reason = refundReason.value.trim()
  if (!order || !canUseOrderActions(order) || order.status !== 'paid' || activeRefund.value !== null
    || !reason || orderLoading.value) return
  const current = generation, account = currentUserId.value, token = getToken()
  const orderRequest = ++orderGeneration
  const isCurrent = () => current === generation && account === currentUserId.value && token === getToken()
    && orderRequest === orderGeneration && activeOrder.value?.order_no === order.order_no
  orderActivity.value = 'refund'; orderError.value = ''
  try {
    const result = await requestBillingRefund(order.order_no, reason, token)
    if (!isCurrent()) return
    if (refundForm.value?.contains(document.activeElement)) {
      // Move focus before removing the form, leaving the result to the status region.
      const close = renewalReturnButton.value ?? orderCloseButton.value
      close?.focus()
    }
    activeRefund.value = result
    refundReason.value = ''
  } catch (error) {
    if (isCurrent()) {
      const conflict = refundConflictMessage(error)
      if (!conflict || conflict === refundAlreadyRequested) activeRefund.value = undefined
      orderError.value = conflict ?? '退款申请未确认，请重新查询退款状态。'
    }
  } finally {
    if (isCurrent()) {
      orderActivity.value = null
      const focused = document.activeElement
      if (focused && refundForm.value?.contains(focused)) {
        void nextTick(() => {
          if (!isCurrent() || shownOrder.value?.order_no !== order.order_no || refundForm.value) return
          if (document.activeElement !== document.body && document.activeElement !== focused) return
          orderRefreshButton.value?.focus()
        })
      }
    }
  }
}
async function copyPaymentCode(event: MouseEvent) {
  const order = shownOrder.value
  if (!order || !canCancelOrder(order) || !order.payment_code_url) return
  const trigger = event.currentTarget
  const scope = capturePaymentScope()
  const request = ++paymentCopyRequest
  const orderRequest = orderGeneration
  const isCurrent = () => scope.isCurrent() && request === paymentCopyRequest
    && orderRequest === orderGeneration && shownOrder.value === order
  paymentCopyFeedback.value = null
  let outcome: 'copied' | 'manual' = 'copied'
  try {
    await navigator.clipboard.writeText(order.payment_code_url)
  } catch {
    outcome = 'manual'
  }
  if (!isCurrent()) return
  paymentCopyFeedback.value = outcome
  if (outcome === 'manual') {
    await nextTick()
    if (isCurrent() && document.activeElement === trigger) paymentLinkField.value?.focus()
  }
}
watch(shownOrder, () => { paymentCopyFeedback.value = null }, { flush: 'sync' })
watch([checkoutWalletSubscription, paymentChannel], ([input, channel]) => {
  resetWalletQuote()
  if (input && channel === 'wallet') void loadWalletQuote()
})
watch(optionsDialogVisible, visible => {
  if (!visible) resetOptionsDraft()
}, { flush: 'sync' })
watch([pricing, creating, savingRenewal, paymentDialogVisible], ([nextPricing, isCreating, isSaving, paymentOpen]) => {
  if ((!nextPricing || isCreating || isSaving || paymentOpen) && optionsDialogVisible.value) closeOptionsDialog()
}, { flush: 'sync' })
watch(entryScope, value => { purchaseScope.value = value })
watch([entryScope, linkedEnterpriseId], ([, id]) => {
  closeOptionsDialog()
  enterpriseLinkUnavailable.value = false
  pendingEnterpriseLink = id
  if (!currentUserId.value || id === null) return
  const renewalEnterprise = renewalDialog.value?.enterpriseId ?? renewalOrderSource.value?.enterpriseId
  if (id !== selectedEnterpriseId.value && (checkoutIntent.value?.enterprise_id || renewalEnterprise
    || grantHistoryDialog.value?.enterpriseId)) {
    orderGeneration++
    creating.value = false
    closePaymentDialog()
  }
  void loadEnterprises()
}, { flush: 'sync' })
watch([purchaseScope, selectedEnterpriseId, enterpriseProduct], () => {
  editedRenewalSeats.value = null
}, { flush: 'sync' })
watch(purchaseScope, () => {
  if (paymentDialog.value?.kind === 'checkout' || renewalDialog.value || renewalOrderSource.value || grantHistoryDialog.value) {
    orderGeneration++
    creating.value = false
    closePaymentDialog()
  }
}, { flush: 'sync' })
watch(selectedEnterpriseId, async id => {
  const request = ++enterpriseWalletGeneration, current = generation
  const account = currentUserId.value, token = getToken()
  enterpriseWallet.value = null
  resetOrderHistory(enterpriseHistory)
  const dialog = paymentDialog.value
  const dialogEnterprise = dialog?.kind === 'checkout' ? dialog.intent.enterprise_id
    : renewalOrderSource.value?.enterpriseId ?? dialog?.enterpriseId
  const staleDialog = Boolean(dialogEnterprise && dialogEnterprise !== id)
    || (dialog?.kind === 'order' && !dialog.loaded)
  const order = activeOrder.value
  const staleOrder = Boolean(order && canUseOrderActions(order) && order.enterprise_id && order.enterprise_id !== id)
  if (staleDialog || (!dialog && staleOrder)) {
    orderGeneration++
    orderActivity.value = null
  }
  if (staleDialog) {
    creating.value = false
    closePaymentDialog()
  }
  if (staleOrder) clearActiveOrder()
  if (!id) { enterpriseWallet.value = null; return }
  const result = await getEnterpriseBillingWallet(id).catch(() => null)
  if (request === enterpriseWalletGeneration && current === generation && id === selectedEnterpriseId.value
    && account === currentUserId.value && token === getToken()) enterpriseWallet.value = result
  if (request === enterpriseWalletGeneration && current === generation && id === selectedEnterpriseId.value
    && account === currentUserId.value && token === getToken()) await loadEnterpriseOrders(id, current)
}, { flush: 'sync' })
watch([currentUserId, () => user.token], () => {
  generation++; orderGeneration++; enterpriseWalletGeneration++
  resetOrderHistory(personalHistory)
  resetOrderHistory(enterpriseHistory)
  loadingEnterprises.value = false; enterpriseListError.value = ''
  pricing.value = null; wallet.value = null; entitlement.value = null; enterprises.value = []; enterpriseWallet.value = null
  clearActiveOrder()
  pricingError.value = ''; walletReadFailed.value = false; entitlementReadFailed.value = false
  orderError.value = ''; loading.value = false; loadingPricing.value = false; creating.value = false
  orderActivity.value = null
  enterpriseLinkUnavailable.value = false
  pendingEnterpriseLink = linkedEnterpriseId.value
  pendingPaidEnterprise = null
  editedRenewalSeats.value = null
  purchaseScope.value = entryScope.value; personalProduct.value = 'personal_credits'; enterpriseProduct.value = 'enterprise_renew'
  closeOptionsDialog()
  closePaymentDialog()
  selectedEnterpriseId.value = null; enterpriseName.value = ''; quantity.value = 1
  paymentChannel.value = 'alipay'; refundReason.value = ''
  if (currentUserId.value) void load()
}, { flush: 'sync' })
onMounted(() => { if (currentUserId.value) void load() })
onBeforeUnmount(() => {
  generation++; orderGeneration++
  resetOrderHistory(personalHistory)
  resetOrderHistory(enterpriseHistory)
  closeOptionsDialog()
  resetCheckout()
})
</script>

<style scoped>
.billing-dialog-status {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.billing-page {
  max-width: 1180px;
  margin: 0 auto;
  padding: 26px;
  color: var(--el-text-color-primary);
}

.page-head, .section-head, .purchase-head, .purchase-actions, .checkout-actions, .order-resume, .order-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.page-head { margin-bottom: 18px; }
.page-head > button { margin-inline-start: auto; }
h1 { margin: 0; font-size: 24px; }
h2 { margin: 0; font-size: 17px; }
.muted, small { color: var(--el-text-color-secondary); font-size: 13px; line-height: 1.55; }
.gate-note, .error-note, .notice { padding: 12px 14px; border-radius: var(--r-md); line-height: 1.55; }
.gate-note, .notice { background: var(--surface-3); border: 1px solid var(--surface-border); }
.error-note { color: var(--el-color-danger); background: var(--el-color-danger-light-9); }

.summary-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 12px; margin: 18px 0; }
.summary-card, .card { background: var(--surface-1); border: 1px solid var(--surface-border); border-radius: var(--r-lg); padding: 18px; }
.summary-card span, .summary-card small { display: block; }
.summary-card span { color: var(--el-text-color-secondary); font-size: 13px; }
.summary-card strong { display: block; margin: 8px 0; font-size: 24px; font-variant-numeric: tabular-nums; }
.summary-card small { font-size: 12px; }
.wallet-summary-heading { display: flex; align-items: center; justify-content: space-between; gap: 4px 8px; flex-wrap: wrap; }
.wallet-summary-heading .wallet-history-link {
  border-color: transparent; background: transparent; color: var(--el-color-primary); padding: 4px 0;
}
.enterprise-subscription { margin: 8px 0; padding-top: 7px; border-top: 1px solid var(--surface-border); }
.enterprise-subscription:empty { display: none; }
.enterprise-subscription > div { display: flex; flex-wrap: wrap; justify-content: space-between; gap: 3px 10px; padding: 4px 0; font-size: 13px; }
.enterprise-subscription dt, .subscription-state { color: var(--el-text-color-secondary); }
.enterprise-subscription dd { margin: 0; font-variant-numeric: tabular-nums; }
.enterprise-subscription dd small { color: var(--el-text-color-secondary); }

.purchase { max-width: 760px; }
.rate-reference-card { max-width: 760px; margin-top: 14px; }
.rate-reference-card > summary { cursor: pointer; font-weight: 600; font-size: 14px; color: var(--el-text-color-primary); }
.rate-reference-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 10px; margin: 12px 0 8px; }
.rate-reference-item { display: grid; gap: 4px; padding: 10px 12px; border-radius: var(--r-md); background: var(--surface-3); font-size: 12.5px; }
.rate-reference-item strong { font-size: 13px; color: var(--el-text-color-primary); }
.rate-reference-item span { color: var(--el-text-color-secondary); font-variant-numeric: tabular-nums; }
.purchase-head { padding-bottom: 14px; border-bottom: 1px solid var(--surface-border); flex-wrap: wrap; }
.purchase-account { display: grid; gap: 4px; min-width: 0; }
.purchase-label { color: var(--el-text-color-secondary); font-size: 12px; }
.purchase-account-name { font-size: 17px; font-weight: 650; overflow-wrap: anywhere; }
.purchase-options-btn { flex: none; min-height: 40px; }
.quick-plan-strip { display: grid; gap: 10px; margin-top: 12px; }
.quick-scope-tabs { display: inline-flex; gap: 4px; width: fit-content; padding: 3px; border-radius: 10px; background: var(--surface-3); border: 1px solid var(--surface-border); }
.quick-scope-tabs button { border: 0; background: transparent; padding: 5px 12px; font-size: 13px; border-radius: 7px; color: var(--el-text-color-secondary); }
.quick-scope-tabs button.active { background: var(--el-bg-color); color: var(--el-color-primary); font-weight: 600; box-shadow: var(--shadow-1); }
.quick-product-cards { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px; }
.quick-plan-card { display: grid; gap: 4px; text-align: left; padding: 11px 13px; border-radius: 10px; border: 1px solid var(--surface-border-strong); background: var(--surface-3); transition: border-color .15s ease, background .15s ease; }
.quick-plan-card strong { font-size: 13.5px; }
.quick-plan-card span { font-size: 12px; color: var(--el-text-color-secondary); font-variant-numeric: tabular-nums; }
.quick-plan-card.selected { border-color: var(--el-color-primary); background: var(--el-color-primary-light-9); }
.purchase-enterprise-error, .options-enterprise-error { display: grid; gap: 10px; justify-items: start; margin-top: 12px; }
.purchase-summary {
  display: grid;
  gap: 10px;
  margin: 14px 0 0;
  padding: 14px 16px;
  background: var(--surface-3);
  border-radius: var(--r-md);
  font-size: 14px;
}
.purchase-summary > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; }
.purchase-actions { justify-content: flex-start; flex-wrap: wrap; margin-top: 14px; }
.options-form { display: grid; gap: 12px; }
.options-form .field { margin: 0; }
.options-fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
.options-fieldset legend { margin-bottom: 8px; font-size: 13px; font-weight: 600; }
.options-scope-group { margin-top: 0; grid-template-columns: repeat(2, minmax(0, 1fr)); }
.options-subtitle { margin: 2px 0 0; font-size: 15px; font-weight: 600; }
.options-field-error { margin: 0; font-size: 13px; padding: 8px 10px; }
.options-preview { margin: 2px 0 0; padding-top: 10px; border-top: 1px solid var(--surface-border); font-size: 14px; }
.options-preview strong { margin-inline-start: 6px; font-size: 18px; font-variant-numeric: tabular-nums; }
.options-action-btn { min-height: 40px; padding-inline: 15px; border-radius: 12px; }
.field { display: grid; gap: 7px; margin: 14px 0; font-size: 13px; }
.field span { font-weight: 600; }
.field small { font-weight: 400; }

input, select, textarea, button {
  font: inherit;
  border: 1px solid var(--surface-border-strong);
  background: var(--el-bg-color-overlay);
  border-radius: var(--r-md);
  padding: 9px 11px;
  color: var(--el-text-color-primary);
}

input, select, textarea { width: 100%; }
button { cursor: pointer; }
button:disabled, .refund-form button[aria-disabled="true"], .checkout-actions button[aria-disabled="true"] {
  opacity: .55;
  cursor: not-allowed;
}
button:focus-visible, a:focus-visible, input:focus-visible, select:focus-visible, textarea:focus-visible {
  outline: 2px solid var(--el-color-primary);
  outline-offset: 2px;
}
.primary { min-width: 140px; border-color: var(--brand-600); background: var(--brand-600); color: white; }
.price { margin: 18px 0 12px; }
.price strong { font-size: 22px; font-variant-numeric: tabular-nums; }
.muted { margin: 10px 0; }

.checkout-summary, .order-meta {
  display: grid;
  gap: 10px;
  margin: 0;
  padding: 16px;
  font-size: 14px;
  background: var(--surface-3);
  border-radius: 16px;
}
.checkout-summary > div, .order-meta > div { display: grid; grid-template-columns: auto minmax(0, 1fr); gap: 12px; }
dt { color: var(--el-text-color-secondary); }
dd { margin: 0; text-align: end; overflow-wrap: anywhere; color: var(--el-text-color-primary); }
.checkout-total { margin-top: 4px; padding-top: 12px; border-top: 1px solid var(--surface-border); align-items: baseline; }
.checkout-total dd { font-size: 26px; line-height: 1.2; font-weight: 650; font-variant-numeric: tabular-nums; }
.payment-options { display: grid; gap: 8px; margin-top: 16px; }
.renewal-settings { justify-self: start; }
.renewal-panel, .wallet-feedback { display: grid; gap: 10px; }
.renewal-panel p, .wallet-feedback p { margin: 0; }
.renewal-attempt {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6px 12px;
  border-block-start: 1px solid var(--surface-border);
  padding-block-start: 10px;
}
.renewal-attempt h3 { margin: 0; font: inherit; }
.renewal-attempt time { display: block; margin-block-start: 3px; font-variant-numeric: tabular-nums; }
.wallet-feedback { margin-top: 12px; }
.wallet-feedback button, .renewal-panel button { justify-self: start; }
.payment-choice {
  min-height: 48px;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 8px 14px;
  border: 1px solid var(--surface-border);
  border-radius: 14px;
  font-size: 14px;
  font-weight: 550;
  cursor: pointer;
  transition: background-color 160ms ease, border-color 160ms ease;
}
.payment-choice.is-selected { border-color: var(--el-color-primary-light-5); background: var(--el-color-primary-light-9); }
.payment-choice input { width: 16px; height: 16px; margin: 0; accent-color: var(--el-color-primary); }
.payment-choice:has(input:disabled) { cursor: not-allowed; }
@media (hover: hover) {
  .payment-choice:not(.is-selected):hover { background: var(--surface-3); }
}

.checkout-actions { justify-content: flex-end; flex-wrap: wrap; gap: 8px; }
.checkout-actions button, .checkout-enterprise { min-height: 42px; padding-inline: 15px; border-radius: 12px; }
.checkout-enterprise { display: inline-flex; align-items: center; justify-content: center; text-decoration: none; }
.order-actions { justify-content: flex-start; flex-wrap: wrap; }
.order-actions a { color: var(--el-color-primary); }
.order-resume, .orders-panel { margin-top: 16px; }
.orders-more { margin-top: 12px; }
.orders-more[aria-disabled="true"] { opacity: 0.65; cursor: wait; }
.order-resume .muted, .order-resume p { margin: 0; }
.order-resume p { margin-top: 4px; }
.qr-area { display: grid; justify-items: center; gap: 8px; margin: 16px 0; }
.qr-area img { box-sizing: border-box; width: 200px; max-width: 100%; height: auto; padding: 10px; background: white; border: 1px solid var(--surface-border); border-radius: 16px; image-rendering: pixelated; }
.qr-area .muted { margin: 0; }
.payment-link-fallback { width: 100%; min-width: 0; }
.refund-form { margin-top: 18px; padding-top: 12px; border-top: 1px solid var(--surface-border); }
.refund-status { margin-top: 15px; padding: 12px; background: var(--surface-3); border-radius: var(--r-md); }
.refund-status p { color: var(--el-text-color-secondary); font-size: 13px; }

.table-wrap { overflow-x: auto; margin-top: 12px; }
table { width: 100%; border-collapse: collapse; text-align: left; font-size: 13px; }
th, td { padding: 10px 12px; border-bottom: 1px solid var(--surface-border); white-space: nowrap; }
th { color: var(--el-text-color-secondary); }

:global(.billing-payment-overlay.el-overlay) {
  --payment-enter-offset: 8px;
  background-color: rgb(20 24 35 / 36%);
  backdrop-filter: blur(4px);
}

:global(.billing-payment-dialog.el-dialog) {
  display: flex;
  flex-direction: column;
  max-width: calc(100% - 32px);
  max-height: calc(100vh - 32px);
  max-height: calc(100dvh - 32px);
  padding: 0;
  border: 1px solid var(--surface-border);
  border-radius: 24px;
  box-shadow: 0 18px 72px rgb(14 16 30 / 18%);
  overflow: hidden;
}

:global(.billing-payment-dialog .el-dialog__header) { flex: none; padding: 21px 24px 12px; }
:global(.billing-payment-dialog .el-dialog__title) { font-size: 18px; font-weight: 650; }
:global(.billing-payment-dialog .el-dialog__headerbtn) { top: 9px; right: 10px; width: 42px; height: 42px; }
:global(.billing-payment-dialog .el-dialog__body) {
  min-height: 0;
  overflow-y: auto;
  overscroll-behavior-y: contain;
  padding: 6px 24px 18px;
}
:global(.billing-payment-dialog .el-dialog__footer) {
  flex: none;
  padding: 12px 24px 16px;
  border-top: 1px solid var(--surface-border);
}

@media (prefers-reduced-motion: no-preference) {
  :global(.billing-payment-fade-enter-active), :global(.billing-payment-fade-leave-active) {
    transition: opacity 180ms ease;
  }
  :global(.billing-payment-fade-enter-active .billing-payment-dialog),
  :global(.billing-payment-fade-leave-active .billing-payment-dialog) {
    transition: transform 180ms cubic-bezier(.2, .75, .3, 1);
  }
  :global(.billing-payment-fade-enter-from), :global(.billing-payment-fade-leave-to) { opacity: 0; }
  :global(.billing-payment-fade-enter-from .billing-payment-dialog),
  :global(.billing-payment-fade-leave-to .billing-payment-dialog) {
    transform: translateY(var(--payment-enter-offset));
  }
}
@media (prefers-reduced-motion: reduce) {
  .payment-choice { transition: none; }
}

@media (max-width: 680px) {
  .billing-page { padding: 16px; }
  .summary-grid { grid-template-columns: 1fr; }
  .purchase, .order-resume, .orders-panel { padding: 14px; }
  .purchase-actions button { flex: 1; min-height: 42px; }
  .options-scope-group { grid-template-columns: 1fr; }
  .checkout-actions button, .checkout-enterprise { flex: 1; }

  :global(.billing-payment-overlay.el-overlay) { --payment-enter-offset: 14px; }
  :global(.billing-payment-dialog.el-dialog) {
    position: fixed;
    inset-inline: 0;
    bottom: 0;
    width: 100% !important;
    max-width: 100% !important;
    max-height: calc(100vh - 12px);
    max-height: calc(100dvh - max(12px, env(safe-area-inset-top)));
    margin: 0;
    border-radius: 24px 24px 0 0;
  }

  :global(.billing-payment-dialog .el-dialog__header),
  :global(.billing-payment-dialog .el-dialog__body),
  :global(.billing-payment-dialog .el-dialog__footer) { padding-inline: 16px; }
  :global(.billing-payment-dialog .el-dialog__footer) { padding-bottom: calc(16px + env(safe-area-inset-bottom)); }
}
</style>
