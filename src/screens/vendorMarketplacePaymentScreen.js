import React, { useCallback, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Linking,
  Platform,
  Text,
  TextInput,
  TouchableOpacity,
  View,
  requireNativeComponent,
} from "react-native";
import { useFocusEffect } from "@react-navigation/native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSelector } from "react-redux";
import {
  EnvironmentEnum,
  PaymentMethodNameEnum,
  PaymentRequest,
  SupportedNetworkEnum,
} from "@rnw-community/react-native-payments";
import StatusBarManager from "../components/StatusBarManager";
import ApplePayButton from "../components/ApplePayButton";
import TapToPayCheckoutButtonContent from "../components/TapToPayCheckoutButtonContent";
import Config from "react-native-config";
import { AppColor } from "../utils/theme";
import {
  callMarketplacePayment_API,
  checkoutMarketplacePayment_API,
  getMarketplacePaymentById_API,
  getVendorComplianceSummary_API,
  updateMarketplaceFinalPaymentTip_API,
} from "../api/appAPI";
import { startTapToPaySale } from "../services/tapToPay-service";
import { isTapToPayReleased } from "../services/tapToPay-release";
import { getVendorPaymentCapabilities } from "../helpers/vendorPaymentCapabilities.helper";
import { assertGooglePayConfiguration } from "../helpers/googlePayConfiguration.helper";
import {
  MarketplaceHeader,
  formatMoney,
  styles,
} from "./vendorMarketplaceShared";

const RTC_PHONE = "800-410-7053";
const APPLE_PAY_MERCHANT_ID =
  Config.APPLE_PAY_MERCHANT_ID || "merchant.roundthecorner.vendor";
const PAYMENT_COUNTRY_CODE = Config.PAYMENT_COUNTRY_CODE || "US";
const PAYMENT_CURRENCY_CODE = Config.PAYMENT_CURRENCY_CODE || "USD";
const NativeGooglePayButton =
  Platform.OS === "android" ? requireNativeComponent("RTCGooglePayButton") : null;
const GOOGLE_PAY_ALLOWED_PAYMENT_METHODS = JSON.stringify([
  {
    type: "CARD",
    parameters: {
      allowedAuthMethods: ["PAN_ONLY", "CRYPTOGRAM_3DS"],
      allowedCardNetworks: ["VISA", "MASTERCARD"],
    },
  },
]);

const tapToPayDiagnostic = (error) => {
  const parts = typeof error?.code === "string" ? error.code.split("|") : [];
  const hasNativeDiagnostic = parts.length >= 5 && parts[0] === "TAP_TO_PAY";
  let nativeDiagnostic;

  if (hasNativeDiagnostic) {
    try {
      nativeDiagnostic = JSON.parse(decodeURIComponent(parts.slice(4).join("|")));
    } catch (_) {
      nativeDiagnostic = undefined;
    }
  }

  return {
    stage: hasNativeDiagnostic ? parts[1] : "unavailable",
    outer: nativeDiagnostic || {
      domain: hasNativeDiagnostic ? parts[2] : "unavailable",
      code: hasNativeDiagnostic ? parts[3] : "unavailable",
      message: error?.message || "Tap to Pay could not be completed.",
    },
  };
};

const safeDiagnosticText = (value) =>
  typeof value === "string" || typeof value === "number"
    ? String(value)
    : "Unavailable";

const formatNativeErrorDiagnostic = (label, diagnostic) => {
  if (!diagnostic) return [];

  const fields = [
    `${label} domain: ${safeDiagnosticText(diagnostic.domain)}`,
    `${label} code: ${safeDiagnosticText(diagnostic.code)}`,
    `${label} message: ${safeDiagnosticText(diagnostic.message)}`,
  ];

  if (typeof diagnostic.localizedFailureReason === "string") {
    fields.push(`${label} failure reason: ${diagnostic.localizedFailureReason}`);
  }

  if (typeof diagnostic.developerInfo === "string") {
    fields.push(`${label} developer info: ${diagnostic.developerInfo}`);
  }

  if (Array.isArray(diagnostic.userInfoKeys)) {
    fields.push(
      `${label} userInfo keys: ${diagnostic.userInfoKeys.filter((key) => typeof key === "string").join(", ") || "None"}`,
    );
  }

  return fields;
};

const APPLE_PAY_METHOD_DATA = {
  supportedMethods: PaymentMethodNameEnum.ApplePay,
  data: {
    merchantIdentifier: APPLE_PAY_MERCHANT_ID,
    supportedNetworks: [
      SupportedNetworkEnum.Visa,
      SupportedNetworkEnum.Mastercard,
    ],
    countryCode: PAYMENT_COUNTRY_CODE,
    currencyCode: PAYMENT_CURRENCY_CODE,
    requestBillingAddress: false,
    requestPayerEmail: false,
    requestShipping: false,
  },
};

const ANDROID_PAY_METHOD_DATA = {
  supportedMethods: PaymentMethodNameEnum.AndroidPay,
  data: {
    supportedNetworks: [
      SupportedNetworkEnum.Visa,
      SupportedNetworkEnum.Mastercard,
    ],
    environment: String(Config.GOOGLE_PAY_ENVIRONMENT).toUpperCase() === "TEST"
      ? EnvironmentEnum.TEST
      : EnvironmentEnum.PRODUCTION,
    countryCode: PAYMENT_COUNTRY_CODE,
    currencyCode: PAYMENT_CURRENCY_CODE,
    requestBillingAddress: false,
    requestPayerEmail: false,
    requestShipping: false,
    merchantId: Config.GOOGLE_PAY_MERCHANT_ID,
    gatewayConfig: {
      gateway: Config.GOOGLE_PAY_GATEWAY,
      gatewayMerchantId: Config.CYBERSOURCE_MERCHANT_ID,
    },
  },
};

const toAmount = (value) => Number(value || 0).toFixed(2);

const VendorMarketplacePaymentScreen = ({ navigation, route }) => {
  const insets = useSafeAreaInsets();
  const [payment, setPayment] = useState(route?.params?.payment || null);
  const [loading, setLoading] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(null);
  const [tapToPayCompliance, setTapToPayCompliance] = useState(null);
  const [tapToPayComplianceLoading, setTapToPayComplianceLoading] = useState(true);
  const [tipInput, setTipInput] = useState(
    String(route?.params?.payment?.tip_amount || ""),
  );
  const { user } = useSelector((state) => state.userReducer);
  const paymentId = route?.params?.paymentId || payment?.payment_id;
  const returnScreen = route?.params?.returnScreen;
  const successMessage = route?.params?.successMessage;

  useFocusEffect(
    useCallback(() => {
      let active = true;
      getVendorComplianceSummary_API()
        .then((response) => {
          if (active) setTapToPayCompliance(response?.data?.compliance || null);
        })
        .catch(() => {
          if (active) setTapToPayCompliance(null);
        })
        .finally(() => {
          if (active) setTapToPayComplianceLoading(false);
        });

      return () => {
        active = false;
      };
    }, [user?._id]),
  );

  const returnAfterPayment = () => {
    if (!returnScreen) {
      navigation.goBack();
      return;
    }
    // Marketplace Vendor home is a tab nested inside bottomRoot, while this
    // payment screen is registered in the parent stack.
    if (returnScreen === "eventVendorMarketplaceScreen") {
      navigation.replace("bottomRoot", {
        screen: "eventVendorMarketplaceScreen",
      });
      return;
    }
    navigation.replace(returnScreen);
  };

  const loadPayment = async () => {
    if (!paymentId) return;
    setLoading(true);
    try {
      const response = await getMarketplacePaymentById_API(paymentId);
      if (response?.success) {
        const nextPayment = response.data?.marketplacePayment;
        setPayment(nextPayment);
        setTipInput(nextPayment?.tip_amount ? String(nextPayment.tip_amount) : "");
        if (nextPayment?.payment_status === "PAID" && returnScreen) {
          if (successMessage) {
            Alert.alert("Payment Successful", successMessage, [
              { text: "OK", onPress: returnAfterPayment },
            ]);
          } else {
            returnAfterPayment();
          }
        }
      }
    } catch (error) {
      Alert.alert("Payment Status", error?.message || "Unable to refresh payment.");
    } finally {
      setLoading(false);
    }
  };

  useFocusEffect(
    useCallback(() => {
      loadPayment();
    }, [paymentId]),
  );

  const payWithWallet = async (method) => {
    if (!payment || paymentLoading) return;
    setPaymentLoading(method);
    let paymentRequest;
    let paymentResponse;
    try {
      const amount = toAmount(payment.total_amount);
      paymentRequest = new PaymentRequest(
        [Platform.OS === "ios" ? APPLE_PAY_METHOD_DATA : ANDROID_PAY_METHOD_DATA],
        {
          displayItems: [
            {
              label:
                payment.payment_type?.replaceAll("_", " ") ||
                "Marketplace Payment",
              amount: { currency: PAYMENT_CURRENCY_CODE, value: amount },
            },
          ],
          total: {
            label: "ROUND THE CORNER LLC",
            amount: { currency: PAYMENT_CURRENCY_CODE, value: amount },
          },
        },
      );

      const isPaymentPossible = await paymentRequest.canMakePayment();
      if (!isPaymentPossible) {
        Alert.alert("Wallet Unavailable", "Please use another payment option.");
        return;
      }

      if (Platform.OS === "android") assertGooglePayConfiguration(Config);
      paymentResponse = await paymentRequest.show();
      const paymentRawToken =
        Platform.OS === "ios"
          ? paymentResponse.details.applePayToken.paymentData
          : paymentResponse.details.androidPayToken.rawToken;

      const response = await checkoutMarketplacePayment_API({
        payment_id: payment.payment_id,
        payload: {
          payment_method: method === "googlePay" ? "GOOGLE_PAY" : "APPLE_PAY",
          payment_data: paymentRawToken,
          expected_total: Number(payment.total_amount || 0),
        },
      });

      if (response?.success) {
        paymentResponse.complete("success");
        setPayment(response.data?.marketplacePayment);
        Alert.alert(
          "Payment Successful",
          successMessage || "Marketplace payment is confirmed.",
          [
            {
              text: "OK",
              onPress: returnAfterPayment,
            },
          ],
        );
      }
    } catch (error) {
      paymentResponse?.complete?.("fail");
      paymentRequest?.abort?.();
      Alert.alert("Payment Failed", error?.message || "Please try again.");
    } finally {
      setPaymentLoading(null);
    }
  };

  const callRtc = async () => {
    try {
      if (paymentId) {
        const response = await callMarketplacePayment_API(paymentId);
        if (response?.data?.marketplacePayment) {
          setPayment(response.data.marketplacePayment);
        }
      }
    } catch (error) {
      Alert.alert("Call Payment", error?.message || "Unable to update payment status.");
    }
    Linking.openURL("tel:8004107053");
  };

  const freeCheckout = payment?.payment_type === "VENDOR_EVENT_FEE"
    && payment?.total_amount != null
    && payment?.total_amount !== ""
    && Number(payment.total_amount) === 0;
  const paid = payment?.payment_status === "PAID";
  const processing = payment?.payment_status === "PROCESSING";
  const isFinalEventPayment = payment?.payment_type === "FINAL_EVENT_PAYMENT";
  const paymentCapabilities = getVendorPaymentCapabilities(user);
  const isTapToPayCompliant =
    !!tapToPayCompliance?.eligible && Number(tapToPayCompliance?.score) === 100;
  const canUseCash =
    isFinalEventPayment && paymentCapabilities.cash;
  const tapToPayOptionAvailable =
    isFinalEventPayment && paymentCapabilities.tapToPay;
  const canUseTapToPay =
    tapToPayOptionAvailable && isTapToPayCompliant;

  const saveTipIfNeeded = async () => {
    const tipAmount = Number(tipInput || 0);
    if (!Number.isFinite(tipAmount) || tipAmount < 0) {
      throw new Error("Enter a valid tip amount.");
    }
    if (Number(payment?.tip_amount || 0) === tipAmount) return payment;
    const response = await updateMarketplaceFinalPaymentTip_API({
      payment_id: payment.payment_id,
      tip_amount: tipAmount,
    });
    const updatedPayment = response?.data?.marketplacePayment;
    if (!response?.success || !updatedPayment) {
      throw new Error("The tip could not be saved.");
    }
    setPayment(updatedPayment);
    return updatedPayment;
  };

  const payWithTapToPay = async () => {
    if (!payment || paymentLoading) return;
    if (!isTapToPayCompliant) {
      Alert.alert(
        "Tap to Pay unavailable",
        tapToPayComplianceLoading
          ? "Checking Tap to Pay compliance status."
          : "Please complete your compliance paperwork to receive Tap to Pay services.",
      );
      return;
    }
    setPaymentLoading("tapToPay");
    try {
      const paymentToCollect = await saveTipIfNeeded();
      const tapToPayResult = await startTapToPaySale({
        amount: Number(paymentToCollect.total_amount || 0),
        reference: paymentToCollect.payment_id,
        metadata: {
          paymentId: paymentToCollect.payment_id,
          paymentType: paymentToCollect.payment_type,
        },
      });
      const response = await checkoutMarketplacePayment_API({
        payment_id: paymentToCollect.payment_id,
        payload: {
          payment_method: "TAP_TO_PAY",
          payment_data: tapToPayResult?.opaqueToken || tapToPayResult,
          expected_total: Number(paymentToCollect.total_amount || 0),
        },
      });
      if (response?.success) {
        setPayment(response.data?.marketplacePayment);
        Alert.alert(
          "Payment Successful",
          successMessage || "Final event payment is confirmed.",
          [
            {
              text: "OK",
              onPress: returnAfterPayment,
            },
          ],
        );
      }
    } catch (error) {
      if (error?.code === "E_TAP_TO_PAY_OS_UNSUPPORTED") {
        Alert.alert(
          "Software Update Required",
          error?.message ||
            "Tap to Pay on iPhone requires the latest version of iOS. Update this iPhone in Settings and try again.",
        );
        setPaymentLoading(null);
        return;
      }
      if (error?.code === "E_TAP_TO_PAY_SETUP_REPAIR_REQUIRED") {
        Alert.alert(
          "Tap to Pay Setup Needs Repair",
          "This iPhone's existing Tap to Pay terminal must be reactivated before accepting another payment. The customer was not charged.",
          [
            { text: "Not Now", style: "cancel" },
            {
              text: "Repair Setup",
              onPress: () => navigation.navigate("authTapToPaySetupScreen", {
                repairRequired: true,
              }),
            },
          ],
        );
        setPaymentLoading(null);
        return;
      }
      const diagnostic = tapToPayDiagnostic(error);
      const outerDiagnostic = diagnostic.outer;
      const firstUnderlying = outerDiagnostic?.underlying;
      const secondUnderlying = firstUnderlying?.underlying;
      Alert.alert(
        "Tap to Pay Diagnostic",
        [
          `Stage: ${diagnostic.stage}`,
          ...formatNativeErrorDiagnostic("Outer", outerDiagnostic),
          ...formatNativeErrorDiagnostic("Underlying 1", firstUnderlying),
          ...formatNativeErrorDiagnostic("Underlying 2", secondUnderlying),
        ].join("\n\n"),
      );
    } finally {
      setPaymentLoading(null);
    }
  };

  const payWithCash = async () => {
    if (!payment || paymentLoading) return;
    let paymentToCollect;
    try {
      setPaymentLoading("cashTip");
      paymentToCollect = await saveTipIfNeeded();
    } catch (error) {
      setPaymentLoading(null);
      Alert.alert("Tip", error?.message || "Unable to save the tip.");
      return;
    }
    setPaymentLoading(null);
    Alert.alert(
      "Confirm Cash Payment",
      `Confirm cash payment of ${formatMoney(paymentToCollect.total_amount || 0)}?`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Confirm",
          onPress: async () => {
            setPaymentLoading("cash");
            try {
              const response = await checkoutMarketplacePayment_API({
                payment_id: paymentToCollect.payment_id,
                payload: {
                  payment_method: "CASH",
                  expected_total: Number(paymentToCollect.total_amount || 0),
                },
              });
              if (response?.success) {
                setPayment(response.data?.marketplacePayment);
                Alert.alert(
                  "Payment Successful",
                  successMessage || "Final event cash payment is confirmed.",
                  [
                    {
                      text: "OK",
                      onPress: returnAfterPayment,
                    },
                  ],
                );
              }
            } catch (error) {
              Alert.alert(
                "Cash Payment Failed",
                error?.message || "Please try again.",
              );
            } finally {
              setPaymentLoading(null);
            }
          },
        },
      ],
    );
  };

  const completeFreeCheckout = async () => {
    if (!freeCheckout || !payment?.payment_id || paymentLoading) return;
    setPaymentLoading("free");
    try {
      const response = await checkoutMarketplacePayment_API({
        payment_id: payment.payment_id,
        payload: { payment_method: "FREE", expected_total: 0 },
      });
      if (!response?.success) throw new Error(response?.message || "Unable to confirm free registration.");
      setPayment(response.data?.marketplacePayment);
      Alert.alert("Registration Confirmed", "Your free event registration is confirmed.", [
        { text: "OK", onPress: returnAfterPayment },
      ]);
    } catch (error) {
      Alert.alert("Free Registration", error?.message || "Unable to confirm free registration.");
    } finally {
      setPaymentLoading(null);
    }
  };

  return (
    <View style={[styles.container, { paddingTop: insets.top }]}>
      <StatusBarManager />
      <MarketplaceHeader title="Marketplace Payment" navigation={navigation} />
      <View style={styles.body}>
        <View style={styles.card}>
          <Text style={styles.title}>
            {paid ? "Payment Confirmed" : "Awaiting Payment Confirmation"}
          </Text>
          <Text style={styles.meta}>
            Amount due: {formatMoney(payment?.total_amount || 0)}
          </Text>
          {isFinalEventPayment ? (
            <>
              <Text style={styles.meta}>
                Original awarded amount: {formatMoney(
                  payment?.original_award_amount ?? payment?.base_amount ?? 0,
                )}
              </Text>
              {Number(payment?.fee_amount || 0) > 0 ? (
                <Text style={styles.meta}>
                  Platform & Service Fee ({(Number(payment?.fee_rate || 0) * 100).toFixed(1)}%): {formatMoney(payment.fee_amount)}
                </Text>
              ) : null}
              <Text style={styles.meta}>
                Tip: {formatMoney(payment?.tip_amount || 0)}
              </Text>
            </>
          ) : null}
          {payment?.payment_type === "VENDOR_EVENT_FEE" && Number(payment?.fee_amount || 0) > 0 ? (
            <Text style={styles.meta}>
              Platform & Service Fee ({(Number(payment?.fee_rate || 0) * 100).toFixed(1)}%): {formatMoney(payment.fee_amount)}
            </Text>
          ) : null}
          <Text style={styles.meta}>
            Type: {payment?.payment_type?.replaceAll("_", " ") || "Vendor Event Fee"}
          </Text>
          <Text style={styles.meta}>Status: {payment?.payment_status || "PENDING"}</Text>
          <Text style={styles.meta}>
            {freeCheckout
              ? "Confirm your free registration to participate in this event."
              : isFinalEventPayment
              ? "Use Tap to Pay or Cash to complete this final event payment."
              : "Use Apple Pay or Google Pay to complete this marketplace payment, or call RTC for help."}
          </Text>
        </View>

        {loading ? <ActivityIndicator color={AppColor.primary} /> : null}

        {isFinalEventPayment && !paid ? (
          <View style={styles.card}>
            <Text style={styles.label}>Optional Tip</Text>
            <Text style={styles.meta}>
              Ask the coordinator whether they would like to leave a tip before
              collecting payment.
            </Text>
            <TextInput
              value={tipInput}
              onChangeText={(value) => setTipInput(value.replace(/[^0-9.]/g, ""))}
              placeholder="0.00"
              keyboardType="decimal-pad"
              editable={!processing && !paymentLoading}
              style={styles.input}
            />
          </View>
        ) : null}

        {processing ? (
          <Text style={[styles.meta, { marginTop: 12 }]}>
            Payment is processing. Refresh to see the completed status.
          </Text>
        ) : null}

        {!paid && !processing ? (
          <>
            {freeCheckout ? (
              <TouchableOpacity activeOpacity={0.7} style={styles.button} disabled={!!paymentLoading} onPress={completeFreeCheckout}>
                <Text style={styles.buttonText}>{paymentLoading === "free" ? "Confirming..." : "Complete Free Registration"}</Text>
              </TouchableOpacity>
            ) : tapToPayOptionAvailable ? (
              <TouchableOpacity
                activeOpacity={0.7}
                style={[styles.button, !isTapToPayReleased && { opacity: 0.5 }]}
                disabled={!isTapToPayReleased || !!paymentLoading}
                onPress={isTapToPayReleased ? payWithTapToPay : undefined}
                accessibilityRole="button"
                accessibilityLabel="Tap to Pay coming soon"
                accessibilityHint={`Total ${formatMoney(payment?.total_amount || 0)}`}
              >
                {!isTapToPayReleased ? (
                  <Text style={styles.buttonText}>Tap to Pay — Coming Soon</Text>
                ) : paymentLoading === "tapToPay" ? (
                  <Text style={styles.buttonText}>Processing...</Text>
                ) : (
                  <TapToPayCheckoutButtonContent
                    color={AppColor.white}
                    labelStyle={styles.buttonText}
                    total={`Total ${formatMoney(payment?.total_amount || 0)}`}
                    totalStyle={[styles.buttonText, { fontSize: 13, marginTop: 2 }]}
                  />
                )}
              </TouchableOpacity>
            ) : null}

            {!freeCheckout && canUseCash ? (
              <TouchableOpacity
                activeOpacity={0.7}
                style={[styles.secondaryButton, { marginTop: 12 }]}
                disabled={!!paymentLoading}
                onPress={payWithCash}
              >
                <Text style={styles.secondaryButtonText}>
                  {["cash", "cashTip"].includes(paymentLoading)
                    ? "Processing..."
                    : `Cash ${formatMoney(payment?.total_amount || 0)}`}
                </Text>
              </TouchableOpacity>
            ) : null}

            {!freeCheckout && !isFinalEventPayment && Platform.OS === "ios" ? (
              <ApplePayButton
                buttonType="checkout"
                disabled={!!paymentLoading}
                onPress={() => payWithWallet("applePay")}
                style={[styles.button, canUseTapToPay && { marginTop: 12 }]}
              />
            ) : !freeCheckout && !isFinalEventPayment ? (
              <NativeGooglePayButton
                allowedPaymentMethods={GOOGLE_PAY_ALLOWED_PAYMENT_METHODS}
                disabled={!!paymentLoading}
                onGooglePayPress={() => payWithWallet("googlePay")}
                style={{ height: 48, marginTop: 12, width: "100%" }}
              />
            ) : null}

            {!freeCheckout && !isFinalEventPayment ? (
              <TouchableOpacity
                activeOpacity={0.7}
                style={[styles.secondaryButton, { marginTop: 12 }]}
                onPress={callRtc}
                disabled={!!paymentLoading}
              >
                <Text style={styles.secondaryButtonText}>
                  Call RTC to Complete Payment
                </Text>
              </TouchableOpacity>
            ) : null}
          </>
        ) : null}

        <TouchableOpacity
          activeOpacity={0.7}
          style={[styles.secondaryButton, { marginTop: 12 }]}
          onPress={loadPayment}
          disabled={loading}
        >
          <Text style={styles.secondaryButtonText}>
            {loading ? "Refreshing..." : "Refresh Payment Status"}
          </Text>
        </TouchableOpacity>

        <Text style={[styles.meta, { marginTop: 12 }]}>
          RTC phone: {RTC_PHONE}
        </Text>
      </View>
    </View>
  );
};

export default VendorMarketplacePaymentScreen;
