import React, { useCallback, useEffect, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import Ionicons from "react-native-vector-icons/Ionicons";
import { useDispatch, useSelector } from "react-redux";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  getBankDetail_API,
  getEmployeeTapToPayTraining_API,
  getUserDetail_API,
  getVendorComplianceSummary_API,
  updateFoodtruckSubscription_API,
} from "../api/appAPI";
import StatusBarManager from "../components/StatusBarManager";
import { setVendorOnboardingStep } from "../redux/slices/authSlice";
import { setUser } from "../redux/slices/userSlice";
import {
  activateTapToPay,
  getLocalTapToPayActivationStatus,
  getTapToPayTerminalState,
  syncTapToPayTerminalStatus,
} from "../services/tapToPay-service";
import tapToPayConfig from "../services/tapToPay-config";
import { isTapToPayReleased } from "../services/tapToPay-release";
import { AppColor, Mulish400, Mulish600, Mulish700 } from "../utils/theme";

const AuthTapToPaySetupScreen = ({ navigation, route }) => {
  const insets = useSafeAreaInsets();
  const dispatch = useDispatch();
  const { user } = useSelector((state) => state.userReducer);
  const isOnboardingFlow = route?.params?.onboardingFlow === true;
  const isTapToPayUpgradeFlow = route?.params?.tapToPayUpgradeFlow === true;
  const repairRequested = route?.params?.repairRequired === true;
  const isEmployeeSession =
    user?.userType === "EMPLOYEE" || user?.role === "EMPLOYEE";
  const isMarketplaceVendor = user?.vendorSubtype === "EVENT_VENDOR";
  const [compliance, setCompliance] = useState(null);
  const [loadingCompliance, setLoadingCompliance] = useState(true);
  const [complianceLoadFailed, setComplianceLoadFailed] = useState(false);
  const [activating, setActivating] = useState(false);
  const [terminalReady, setTerminalReady] = useState(false);
  const [terminalSuffix, setTerminalSuffix] = useState("");
  const [terminalActivationStatus, setTerminalActivationStatus] = useState("UNKNOWN");
  const [reactivationRequired, setReactivationRequired] = useState(repairRequested);
  const [hasPaymentDetails, setHasPaymentDetails] = useState(null);
  const [employeeTraining, setEmployeeTraining] = useState(null);
  const [loadingEmployeeTraining, setLoadingEmployeeTraining] = useState(isEmployeeSession);
  const terminalSerial = isMarketplaceVendor
    ? user?.eventVendorProfile?.tap_to_pay_serial_number || ""
    : user?.foodTruck?.tap_to_pay_serial_number || "";
  const isCompliant = isMarketplaceVendor || (
    compliance?.eligible === true && Number(compliance?.score) === 100
  );
  const isReadyForSetup = isCompliant
    && (!isEmployeeSession || employeeTraining?.compliant === true);
  const canActivate = ["ios", "android"].includes(Platform.OS)
    && tapToPayConfig.enabled
    && isReadyForSetup
    && !loadingCompliance
    && !loadingEmployeeTraining;

  const loadCompliance = useCallback(async () => {
    if (isMarketplaceVendor) {
      setCompliance({ eligible: true, score: 100 });
      setComplianceLoadFailed(false);
      setLoadingCompliance(false);
      return;
    }
    setLoadingCompliance(true);
    setComplianceLoadFailed(false);
    try {
      const response = await getVendorComplianceSummary_API({
        // Employees must use /vendor-compliance/me. The backend resolves the
        // employer's food truck from the authenticated employee record. The
        // explicit food-truck route is intentionally vendor/admin-only.
        foodtruck_id: isEmployeeSession ? undefined : user?.foodTruck?._id,
      });
      setCompliance(response?.data?.compliance || null);
    } catch {
      setCompliance(null);
      setComplianceLoadFailed(true);
    } finally {
      setLoadingCompliance(false);
    }
  }, [isEmployeeSession, isMarketplaceVendor, user?.foodTruck?._id]);

  useEffect(() => {
    loadCompliance();
  }, [loadCompliance]);

  useEffect(() => {
    if (!isEmployeeSession) {
      setLoadingEmployeeTraining(false);
      return undefined;
    }
    let active = true;
    setLoadingEmployeeTraining(true);
    getEmployeeTapToPayTraining_API()
      .then((response) => {
        if (active) setEmployeeTraining(response?.data?.training || null);
      })
      .catch(() => {
        if (active) setEmployeeTraining(null);
      })
      .finally(() => {
        if (active) setLoadingEmployeeTraining(false);
      });
    return () => {
      active = false;
    };
  }, [isEmployeeSession]);

  useEffect(() => {
    let active = true;
    getLocalTapToPayActivationStatus()
      .then(async (localStatus) => {
        if (!active) return;
        const deviceId = String(
          isMarketplaceVendor
            ? terminalSerial || localStatus?.deviceId || ""
            : localStatus?.deviceId || terminalSerial || "",
        ).trim();
        if (!deviceId) return;
        setTerminalSuffix(deviceId.slice(-4));
        let serverStatus = await getTapToPayTerminalState({
          deviceId,
          marketplaceVendor: isMarketplaceVendor,
        });
        if (
          localStatus?.activated &&
          !isMarketplaceVendor &&
          !serverStatus?.reactivation_required
        ) {
          serverStatus = await syncTapToPayTerminalStatus({
            marketplaceVendor: isMarketplaceVendor,
          });
        }
        if (!active) return;
        const confirmed =
          localStatus?.activated === true &&
          serverStatus?.status === "ACTIVE" &&
          serverStatus?.activation_status === "SUCCEEDED" &&
          serverStatus?.reactivation_required !== true &&
          !repairRequested;
        setTerminalReady(confirmed);
        setTerminalActivationStatus(
          serverStatus?.activation_status ||
            (confirmed ? "SUCCEEDED" : "UNKNOWN"),
        );
        setReactivationRequired(
          repairRequested || serverStatus?.reactivation_required === true,
        );
      })
      .catch(() => {
        if (active && terminalSerial) {
          setTerminalSuffix(terminalSerial.slice(-4));
          setTerminalReady(false);
        }
      });
    return () => {
      active = false;
    };
  }, [isMarketplaceVendor, terminalSerial]);

  const loadPaymentDetails = useCallback(async () => {
    try {
      const response = await getBankDetail_API();
      setHasPaymentDetails(!!response?.data?.bankDetail);
    } catch {
      setHasPaymentDetails(false);
    }
  }, []);

  useEffect(() => {
    if (isTapToPayUpgradeFlow) loadPaymentDetails();
  }, [isTapToPayUpgradeFlow, loadPaymentDetails]);

  const continueToPayment = async () => {
    if (!isCompliant || !terminalReady) {
      Alert.alert(
        "Tap to Pay Setup Required",
        "Complete Tap to Pay activation on this device before continuing to Payment Details.",
      );
      return;
    }
    if (isTapToPayUpgradeFlow) {
      if (hasPaymentDetails !== true) {
        navigation.reset({
          index: 0,
          routes: [{
            name: "authFoodTruckBankDetailScreen",
            params: { tapToPayUpgradeFlow: true },
          }],
        });
        return;
      }
      try {
        await updateFoodtruckSubscription_API({
          planId: user?.foodTruck?.plan?._id || user?.foodTruck?.planId,
          complete_tap_to_pay_upgrade: true,
        });
        navigation.reset({ index: 0, routes: [{ name: "splash" }] });
      } catch (error) {
        Alert.alert(
          "Unable to Finish Setup",
          error?.message || "Tap to Pay setup could not be completed. Please try again.",
        );
      }
      return;
    }
    if (!isOnboardingFlow) {
      navigation.goBack();
      return;
    }
    dispatch(setVendorOnboardingStep("PAYMENT"));
    navigation.reset({
      index: 0,
      routes: [{
        name: "authFoodTruckBankDetailScreen",
        params: { onboardingFlow: true },
      }],
    });
  };

  const returnToCompliance = () => {
    if (isTapToPayUpgradeFlow) {
      navigation.reset({
        index: 0,
        routes: [{
          name: "vendorComplianceScreen",
          params: { tapToPayUpgradeFlow: true },
        }],
      });
      return;
    }
    if (!isOnboardingFlow) {
      navigation.goBack();
      return;
    }
    dispatch(setVendorOnboardingStep("COMPLIANCE"));
    navigation.reset({
      index: 0,
      routes: [{
        name: "vendorComplianceScreen",
        params: { onboardingFlow: true },
      }],
    });
  };

  const handleActivation = async () => {
    if (!canActivate) return;
    setActivating(true);
    try {
      const localStatus = await getLocalTapToPayActivationStatus().catch(() => null);
      const existingDeviceId = String(
        localStatus?.deviceId || terminalSerial || "",
      ).trim();
      const serverStatus = existingDeviceId
        ? await getTapToPayTerminalState({
            deviceId: existingDeviceId,
            marketplaceVendor: isMarketplaceVendor,
          }).catch(() => null)
        : null;
      const result = await activateTapToPay({
        marketplaceVendor: isMarketplaceVendor,
        forceReactivation:
          repairRequested ||
            reactivationRequired ||
            serverStatus?.reactivation_required === true,
        existingDeviceId: existingDeviceId || null,
      });
      setTerminalSuffix(result?.terminalSerialSuffix || "");
      setTerminalReady(result?.activated === true);
      setTerminalActivationStatus("SUCCEEDED");
      setReactivationRequired(false);

      // Activation is complete once the SDK result has been registered. Keep
      // the profile refresh best-effort so a slow follow-up request cannot
      // leave the setup button spinning after a successful activation.
      if (user?._id) {
        void getUserDetail_API(user._id)
          .then((refreshed) => {
            if (refreshed?.success && refreshed?.data?.user) {
              dispatch(setUser(refreshed.data.user));
            }
          })
          .catch(() => {});
      }

      Alert.alert(
        "Tap to Pay Is Ready",
        "This device is activated and its terminal serial ID has been saved to your RDC profile.",
      );
    } catch (error) {
      const rawMessage = String(
        error?.message || error?.error?.message || error?.data?.message || "",
      );
      const isOwnershipConflict = /already in use on another vendor account/i.test(
        rawMessage,
      );
      const isPendingActivation =
        isOwnershipConflict || /status code 400/i.test(rawMessage);
      setTerminalReady(false);
      setTerminalActivationStatus(isPendingActivation ? "PENDING" : "FAILED");
      const message = isOwnershipConflict
        ? "This phone is already in use on another vendor account. Activation remains pending. Contact RTC support or an administrator for device reassignment."
        : isPendingActivation
          ? "Tap to Pay activation is pending. Ask RTC support to resend the reactivation request, then try again."
        : rawMessage || "Tap to Pay could not be activated. Please try again.";
      Alert.alert(
        isPendingActivation ? "Pending Activation" : "Tap to Pay Setup",
        message,
      );
    } finally {
      setActivating(false);
    }
  };

  const statusText = loadingCompliance
    ? "Checking compliance eligibility…"
    : complianceLoadFailed
      ? "Unable to verify vendor compliance. Please return and try again."
    : isEmployeeSession && loadingEmployeeTraining
      ? "Checking annual employee training…"
      : isEmployeeSession && !employeeTraining?.compliant
        ? "Complete the annual Tap to Pay training in your employee profile before setting up this device."
    : isCompliant
      ? isMarketplaceVendor
        ? "Marketplace Vendor account approved — this device is eligible for setup."
        : "Compliance complete — this device is eligible for setup."
      : "Complete all required compliance items before activating Tap to Pay.";

  return (
    <View style={styles.container}>
      <StatusBarManager barStyle="dark-content" backgroundColor={AppColor.white} />
      <View style={[styles.header, { paddingTop: insets.top + 12 }]}>
        <TouchableOpacity onPress={returnToCompliance} style={styles.backButton}>
          <Ionicons name="chevron-back" size={26} color={AppColor.black} />
        </TouchableOpacity>
        <Text style={styles.headerTitle}>Tap to Pay Setup</Text>
        <View style={styles.backButton} />
      </View>

      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: insets.bottom + 28 }]}
        showsVerticalScrollIndicator={false}
      >
        <View style={styles.iconContainer}>
          <Ionicons name="phone-portrait-outline" size={48} color={AppColor.primary} />
        </View>
        <Text style={styles.title}>Set Up Tap to Pay</Text>
        <Text style={styles.subtitle}>
          Accept contactless debit cards, credit cards, and digital wallets directly on a compatible device.
        </Text>

        <View style={styles.statusCard}>
          {loadingCompliance || loadingEmployeeTraining ? (
            <ActivityIndicator size="small" color={AppColor.primary} />
          ) : (
            <Ionicons
              name={isReadyForSetup ? "checkmark-circle" : "alert-circle-outline"}
              size={24}
              color={isReadyForSetup ? AppColor.primary : "#B42318"}
            />
          )}
          <Text style={styles.statusText}>{statusText}</Text>
        </View>

        <View style={styles.instructionsCard}>
          <Text style={styles.instructionsTitle}>Before you begin</Text>
          <Text style={styles.instruction}>• Use the phone that will accept customer payments.</Text>
          <Text style={styles.instruction}>• Keep this phone connected to the internet.</Text>
          <Text style={styles.instruction}>• Follow the Tap to Pay setup instructions shown and activation prompts in RDC.</Text>
          <Text style={styles.instruction}>• RDC securely supplies the activation code—you will not need to contact support or enter it manually.</Text>
        </View>

        {terminalSerial || terminalSuffix ? (
          <View style={terminalReady ? styles.readyCard : styles.pendingCard}>
            <Ionicons
              name={terminalReady ? "checkmark-circle" : "time-outline"}
              size={24}
              color={terminalReady ? AppColor.primary : "#9A6700"}
            />
            <View style={styles.readyTextContainer}>
              <Text style={terminalReady ? styles.readyTitle : styles.pendingTitle}>
                {terminalReady
                  ? "Tap to Pay Active"
                  : terminalActivationStatus === "FAILED"
                    ? "Activation Not Completed"
                    : "Pending Activation"}
              </Text>
              <Text style={styles.readyText}>
                Serial ID ending in {terminalSuffix || terminalSerial.slice(-4)}
              </Text>
            </View>
          </View>
        ) : null}

        <TouchableOpacity
          activeOpacity={0.7}
          disabled={!isTapToPayReleased || !canActivate || activating}
          onPress={isTapToPayReleased ? handleActivation : undefined}
          style={[
            styles.primaryButton,
            (!isTapToPayReleased || !canActivate || activating) && styles.disabledButton,
          ]}
        >
          {!isTapToPayReleased ? (
            <Text style={styles.primaryButtonText}>Tap to Pay — Coming Soon</Text>
          ) : activating ? (
            <ActivityIndicator color={AppColor.white} />
          ) : (
            <Text style={styles.primaryButtonText}>
              {reactivationRequired
                ? "Reactivate Tap to Pay"
                : terminalSerial
                  ? "Verify or Set Up This Device"
                  : "Set Up Tap to Pay"}
            </Text>
          )}
        </TouchableOpacity>

        {!loadingCompliance && !isCompliant ? (
          <TouchableOpacity onPress={returnToCompliance} style={styles.secondaryButton}>
            <Text style={styles.secondaryButtonText}>Return to Compliance</Text>
          </TouchableOpacity>
        ) : null}

        {(isOnboardingFlow || isTapToPayUpgradeFlow) && terminalReady ? (
          <TouchableOpacity
            onPress={continueToPayment}
            style={styles.continueButton}
          >
            <Text style={styles.continueButtonText}>
              {isTapToPayUpgradeFlow && hasPaymentDetails === true
                ? "Finish Setup"
                : "Next: Payment Details"}
            </Text>
          </TouchableOpacity>
        ) : null}
      </ScrollView>
    </View>
  );
};

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: AppColor.white },
  header: {
    minHeight: 76,
    paddingHorizontal: 16,
    paddingBottom: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: 1,
    borderBottomColor: "#E5E7EB",
  },
  backButton: { width: 40, minHeight: 40, justifyContent: "center" },
  headerTitle: { fontFamily: Mulish700, fontSize: 20, color: AppColor.text },
  content: { paddingHorizontal: 24, paddingTop: 28 },
  iconContainer: {
    width: 88,
    height: 88,
    borderRadius: 44,
    backgroundColor: "#EAF5EF",
    alignItems: "center",
    justifyContent: "center",
    alignSelf: "center",
  },
  title: {
    marginTop: 20,
    fontFamily: Mulish700,
    fontSize: 25,
    color: AppColor.text,
    textAlign: "center",
  },
  subtitle: {
    marginTop: 10,
    fontFamily: Mulish400,
    fontSize: 16,
    lineHeight: 24,
    color: AppColor.textHighlighter,
    textAlign: "center",
  },
  statusCard: {
    marginTop: 24,
    borderRadius: 12,
    padding: 16,
    backgroundColor: "#F7F9FA",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  statusText: { flex: 1, fontFamily: Mulish600, fontSize: 15, lineHeight: 21, color: AppColor.text },
  instructionsCard: {
    marginTop: 16,
    padding: 18,
    borderWidth: 1,
    borderColor: "#D8E0E5",
    borderRadius: 12,
  },
  instructionsTitle: { fontFamily: Mulish700, fontSize: 17, color: AppColor.text, marginBottom: 8 },
  instruction: { fontFamily: Mulish400, fontSize: 15, lineHeight: 23, color: AppColor.textHighlighter, marginTop: 5 },
  readyCard: {
    marginTop: 16,
    padding: 16,
    borderRadius: 12,
    backgroundColor: "#EAF5EF",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  pendingCard: {
    marginTop: 16,
    padding: 16,
    borderRadius: 12,
    backgroundColor: "#FFF8E6",
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  readyTextContainer: { flex: 1 },
  readyTitle: { fontFamily: Mulish700, fontSize: 16, color: AppColor.primary },
  pendingTitle: { fontFamily: Mulish700, fontSize: 16, color: "#9A6700" },
  readyText: { marginTop: 2, fontFamily: Mulish400, fontSize: 14, color: AppColor.text },
  primaryButton: {
    minHeight: 52,
    marginTop: 24,
    paddingHorizontal: 18,
    borderRadius: 9,
    backgroundColor: AppColor.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  disabledButton: { opacity: 0.45 },
  primaryButtonText: { fontFamily: Mulish700, fontSize: 16, color: AppColor.white, textAlign: "center" },
  secondaryButton: {
    minHeight: 50,
    marginTop: 12,
    borderRadius: 9,
    borderWidth: 1,
    borderColor: AppColor.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  secondaryButtonText: { fontFamily: Mulish700, fontSize: 16, color: AppColor.primary },
  continueButton: { minHeight: 50, marginTop: 12, alignItems: "center", justifyContent: "center" },
  continueButtonText: { fontFamily: Mulish700, fontSize: 16, color: AppColor.primary },
});

export default AuthTapToPaySetupScreen;
