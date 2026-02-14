// File: BetSlip.jsx
import React, { useEffect, useState, useRef } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../../context/authContext";
import useUserSummary from "../../hooks/userSummary";
import axios from "axios";
import API from "../../apis/API";
import { toast } from "react-toastify";
import { useExposure } from "../../context/ExposureContext";
import useStakeHook from "../../hooks/useStakeHook";
import { useBet } from "../../context/BetContext";

const BetSlip = ({
  selectedOdds: initialSelectedOdds,
  onClose,
  matchId,
  seriesId,
  bet_category,
  name,
  team_selected,
  latestRunners = [],
  // fetchBets,
  matchName,
  onPLChange,
  totalPL,
  matchRunners,
  matchSetting,
  matchTime,
  onBetChange,
  userBets = [], // <-- NEW: list of bets fetched from server (DB)
}) => {
  const { stakeVal } = useStakeHook();
  const [stake, setStake] = useState("");
  // const { fetchBets } = useBet();
  useEffect(() => {
    if (stakeVal?.defaultStake) {
       setStake(String(stakeVal.defaultStake)); // ✅ keep string
    }
  }, [stakeVal?.defaultStake]);

  const [auth] = useAuth();
  const { summary, disUserSummary } = useUserSummary();
  const navigate = useNavigate();
  const location = useLocation();
  const [selectedOdds, setSelectedOdds] = useState(initialSelectedOdds || {});
  console.log(selectedOdds)
  const [showMessage, setShowMessage] = useState(false);
  const [waitingForBetterOdds, setWaitingForBetterOdds] = useState(false);
  const { fetchExposure, totalExposure } = useExposure();
  const [isPlacingBet, setIsPlacingBet] = useState(false); // 🔥 NEW
  // console.log("selectedOdds",selectedOdds)
  const runnersVersionRef = useRef(null);
  const intervalIdRef = useRef(null);
  const bestPriceRef = useRef(null);
  const bestSizeRef = useRef(null);
  const startTimeRef = useRef(null);

  const betTimeoutRef = useRef(null);
  const [betExpired, setBetExpired] = useState(false);

  const liveRunner = latestRunners?.[selectedOdds?.index];
  const isLiveSuspended =
    liveRunner?.GameStatus === "SUSPENDED" ||
    liveRunner?.GameStatus === "Ball Running" ||
    liveRunner?.s === "SUSPENDED";
  useEffect(() => {
    // start timer when BetSlip opens
    betTimeoutRef.current = setTimeout(() => {
      setBetExpired(true);   // ❌ block bet
      onClose();             // close popup
    }, 50000);

    return () => {
      if (betTimeoutRef.current) {
        clearTimeout(betTimeoutRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (location.state?.stake) setStake(location.state.stake);
    if (location.state?.selectedOdds)
      setSelectedOdds(location.state.selectedOdds);
  }, [location.state]);

  useEffect(() => {
    setSelectedOdds(initialSelectedOdds);
  }, [initialSelectedOdds]);

  const handleKeypadInput = (value) => {
    if (stake === "" && value === "0") return;
    setStake((prev) => prev + value);
  };

  const handleStakeShortcut = (value) => setStake(String(value));
  const handleDelete = () => setStake((prev) => prev.slice(0, -1));
  const handleCancel = () => {
    setStake("");
    onClose();
    onPLChange(null);
  };

  const categoryMap = {
    odds: "autoOdds",
    bookmaker: "bookmaker",
    fancy: "fancy",
    premium: "premium",
    other: "otherMarket",
  };
  const mappedCategory = categoryMap[bet_category] || bet_category;
  const currentLimits = matchSetting?.[0]?.limits?.[mappedCategory] || {};
  const betDelay = currentLimits?.betDelay ?? 3000;

  const getRunnersVersion = (runners, index) => {
    if (!runners?.[index]) return null;
    const runner = runners[index];
    const topBack = runner?.ex?.availableToBack?.[0];
    if (!topBack) return null;
    return `${topBack.price}-${topBack.size}`;
  };

  const checkForBetterBackOdds = (currentOdds, latestRunners, index) => {
    const runner = latestRunners?.[index];
    if (!runner) return false;

    const topBack = runner?.ex?.availableToBack?.[0];
    if (!topBack) return false;

    if (topBack.price > currentOdds) {
      if (!bestSizeRef.current || topBack.size > bestSizeRef.current) {
        bestPriceRef.current = topBack.price;
        bestSizeRef.current = topBack.size;
        return true;
      }
    }
    return false;
  };

  const waitForBetterBackOdds = (selectedOdds, runners, index) => {
    return new Promise((resolve, reject) => {
      bestPriceRef.current = selectedOdds.odds;
      bestSizeRef.current = selectedOdds.size;
      startTimeRef.current = Date.now();
      runnersVersionRef.current = getRunnersVersion(runners, index);
      setWaitingForBetterOdds(true);
      const snapshots = [];
      intervalIdRef.current = setInterval(() => {
        const elapsed = Date.now() - startTimeRef.current;
        const runner = latestRunners[index];

        if (runner?.ex?.availableToBack?.[0]) {
          const topBack = runner.ex.availableToBack[0];
          snapshots.push({
            timestamp: new Date().toISOString(),
            price: topBack.price,
            size: topBack.size,
          });
        }

        const currentVersion = getRunnersVersion(latestRunners, index);
        if (currentVersion !== runnersVersionRef.current) {
          runnersVersionRef.current = currentVersion;
          const foundBetter = checkForBetterBackOdds(
            selectedOdds.odds,
            latestRunners,
            index
          );
          if (foundBetter) {
            clearInterval(intervalIdRef.current);
            setWaitingForBetterOdds(false);
            resolve({
              odds: bestPriceRef.current,
              size: bestSizeRef.current,
            });
            return;
          }
        }

        if (elapsed >= betDelay) {
          clearInterval(intervalIdRef.current);
          setWaitingForBetterOdds(false);
          resolve({
            odds:
              bestPriceRef.current <= selectedOdds.odds
                ? selectedOdds.odds
                : bestPriceRef.current,
            size: bestSizeRef.current,
          });
        }
      }, 300);
    });
  };

  // --------------------- IMPORTANT: Merge DB bets with runtime bet ---------------------
  const calculatePotentialPL = async (stakeAmount) => {
    if (!selectedOdds || !stakeAmount) return;
    const existingOddsBets = [];
    const existingBookmakerBets = [];
    const existingFancyBets = [];
    (userBets || []).forEach((bet) => {
      const betMatchId = bet.seriesMatchId?.match_id || bet.match_id;
      if (!betMatchId) return;
      if (String(betMatchId) !== String(matchId)) return;

      const category = (bet.bet_category || "").toLowerCase();
      if (category === "odds") {
        existingOddsBets.push({
          type: bet.type,
          team: bet.team_selected,
          stake: bet.stake,
          odds: bet.odds,
        });
      } else if (category === "bookmaker") {
        existingBookmakerBets.push({
          type: bet.type,
          team: bet.team_selected,
          stake: bet.stake,
          price: bet.odds,
        });
      } else if (category === "fancy") {
        existingFancyBets.push({
          name: bet.team_selected,
          type: bet.type,
          stake: bet.stake,
          rate: bet.odds,
          score: bet.size,
          conditionMet: bet.type === "yes",
        });
      }
    });

    const runtimeOddObj = {
      type: selectedOdds.type,
      team: team_selected,
      stake: stakeAmount,
      odds: selectedOdds.odds,
    };
    const runtimeBookmakerObj = {
      type: selectedOdds.type,
      team: team_selected,
      stake: stakeAmount,
      price: selectedOdds.odds / 100,
    };
    const runtimeFancyObj = {
      name: team_selected,
      type: selectedOdds.type,
      stake: stakeAmount,
      rate: selectedOdds.size / 100 + 1,
      score: selectedOdds.odds,
      odd: stakeAmount,
      conditionMet: selectedOdds.type === "yes",
    };

    const oddsBets =
      bet_category === "odds"
        ? [...existingOddsBets, runtimeOddObj]
        : existingOddsBets;
    const bookmakerBets =
      bet_category === "bookmaker"
        ? [...existingBookmakerBets, runtimeBookmakerObj]
        : existingBookmakerBets;
    const fancyBets =
      bet_category === "fancy"
        ? [...existingFancyBets, runtimeFancyObj]
        : existingFancyBets;
    const payload = {
      matches: [
        {
          matchName,
          teams: matchRunners.map((r) => r.runnerName),
          oddsBets,
          bookmakerBets,
          fancyBets,
        },
      ],
    };

    try {
      const res = await API.post("/api/bet/calc-all", payload);
      const matchResults = res?.data?.matchResults;
      if (matchResults) {
        const matchData = matchResults[matchName];
        onPLChange(matchData);
      }
    } catch (err) {
      console.error("Error calculating potential P/L:", err);
      onPLChange(null);
    }
  };
  useEffect(() => {
    if (stake && selectedOdds) {
      calculatePotentialPL(parseFloat(stake));
    }
  }, [stake, selectedOdds, userBets]);
  const defaultMin = 1;
  const defaultMax = 100000;

  const stopPlacing = () => {
    setIsPlacingBet(false);
    setWaitingForBetterOdds(false);
    clearInterval(intervalIdRef.current);
  };

  if (isLiveSuspended) {
    toast.error("Market is suspended. Bet cannot be placed.");
    setIsPlacingBet(false);
    return;
  }

  const handlePlaceBet = async () => {
    if (isPlacingBet) return; // ❌ block multi click
    setIsPlacingBet(true);
    const numericStake = parseFloat(stake);
    if (!auth?.user) {
      stopPlacing();
      navigate("/login", {
        state: {
          from: location.pathname + location.search,
          stake,
          selectedOdds,
        },
      });
      return;
    }
    if (!stake || isNaN(numericStake) || numericStake <= 0) {
      toast.error("Please enter a valid stake amount greater than 0.");
      return;
    }
    const maxBhav = currentLimits?.maxBhav;
    if (selectedOdds?.odds > maxBhav) {
      setShowMessage({
        title: `Invalid Bhav`,
        message: `Bhav cannot be greater than existing (Max: ${maxBhav}).`,
      });
      return;
    }
    const minStake =
      matchTime.type === "inplay"
        ? parseFloat(currentLimits?.minBet ?? defaultMin)
        : parseFloat(currentLimits?.preMinBet ?? defaultMin);
    const maxStake =
      matchTime.type === "inplay"
        ? parseFloat(currentLimits?.maxBet ?? defaultMax)
        : parseFloat(currentLimits?.preMaxBet ?? defaultMax);
    const betProfit =
      matchTime.type === "inplay"
        ? parseFloat(currentLimits?.maxProfit ?? Infinity)
        : parseFloat(currentLimits?.preProfitLoss ?? Infinity);
    if (numericStake < minStake) {
      setStake(String(minStake));
      setShowMessage({
        title: `The Minimum stake for ${bet_category} is ₹${minStake}`,
        message: "Your stake has been updated accordingly.",
      });
      return;
    }
    if (numericStake > maxStake) {
      setShowMessage({
        title: `The Maximum stake for ${bet_category} is ${maxStake}`,
        message: "Please reduce your stake amount.",
      });
      return;
    }
    if (totalPL > 0 && totalPL > betProfit) {
      setShowMessage({
        title: "Profit Limit Reached",
        message: `You cannot place this bet. Profit limit is ${betProfit}.`,
      });
      return;
    }
    const walletBalance = parseFloat(summary?.summary?.[0]?.available || 0);
    if (numericStake > walletBalance) {
      stopPlacing();
      setShowMessage({
        title: "Insufficient Balance.",
        // message: `You do not have sufficient balance to place this bet.`,
      });
      return;
    }
    if (totalExposure + numericStake > walletBalance) {
      toast.error("Bet cannot be placed. You have crossed the wallet limit.");
      return;
    }
    let finalOdds = selectedOdds?.odds;
    if (bet_category?.toLowerCase() === "bookmaker") {
      finalOdds = selectedOdds.odds / 100;
    } else if (bet_category?.toLowerCase() === "fancy") {
      finalOdds = 1 + selectedOdds.size / 100;
    }

    if (selectedOdds.type === "back" || selectedOdds.type === "yes" || selectedOdds.type === "lay" || selectedOdds.type === "no") {
      try {
        const betterOdds = await waitForBetterBackOdds(
          selectedOdds,
          latestRunners,
          selectedOdds.index
        );
        const currentDateTime = new Date().toLocaleString();
        const username = auth.user?.username;
        let ip = "0.0.0.0";
        let timezone = "Asia/Kolkata";
        try {
          const res = await axios.get("https://ipapi.co/json/");
          ip = res.data?.ip || "0.0.0.0";
          timezone = res.data?.timezone || "Asia/Kolkata";
        } catch (error) {
          console.error("Error fetching IP address:", error);
        }
        const payload = {
          username,
          stake: numericStake,
          odds:
            bet_category?.toLowerCase() === "bookmaker" ||
              bet_category?.toLowerCase() === "fancy"
              ? finalOdds
              : betterOdds.odds,
          size: betterOdds.size,
          type: selectedOdds.type,
          timestamp: timezone,
          series_id: seriesId,
          match_id: matchId,
          match_type: "PRE",
          IP: ip,
          name: name,
          rate: betterOdds.odds,
          team_selected: team_selected || "unknown",
          selectionId: selectedOdds?.selectionId,
          bet_category: bet_category,
        };
        const response = await API.post("/api/bet/place-bet", payload, {
          headers: { "Content-Type": "application/json" },
        });
        if (response.status === 201) {
          toast.success("Bet placed.");
          // fetchBets();
          // onPLChange(0);
          onBetChange(); 
          onClose();
          fetchExposure();
          disUserSummary();
          if (betTimeoutRef.current) {
            clearTimeout(betTimeoutRef.current);
          }

        } else {
          toast.error(
            `Failed to place bet: ${response.data?.message || "Unknown error"}`
          );
        }
      } catch (err) {
        toast.error(err?.message || "Bet error");
      } finally {
        stopPlacing();
        setIsPlacingBet(false); // 🔓 unlock
        setWaitingForBetterOdds(false);
        clearInterval(intervalIdRef.current);
      }
    } else {
      // non-back immediate place
      const currentDateTime = new Date().toLocaleString();
      const username = auth.user?.username;
      let ip = "0.0.0.0";
      let timezone = "Asia/Kolkata";
      try {
        const res = await axios.get("https://ipapi.co/json/");
        ip = res.data?.ip || "0.0.0.0";
        timezone = res.data?.timezone || "Asia/Kolkata";
      } catch (error) {
        console.error("Error fetching IP address:", error);
      }

      const payload = {
        username,
        stake: numericStake,
        odds:
          bet_category?.toLowerCase() === "bookmaker" ||
            bet_category?.toLowerCase() === "fancy"
            ? finalOdds
            : selectedOdds?.odds,
        size: selectedOdds?.size,
        type: selectedOdds?.type,
        timestamp: timezone,
        series_id: seriesId,
        match_id: matchId,
        match_type: "PRE",
        IP: ip,
        name: name,
        rate: selectedOdds.odds,
        team_selected: team_selected || "unknown",
        selectionId: selectedOdds?.selectionId,
        bet_category: bet_category,
      };

      try {
        const response = await API.post("/api/bet/place-bet", payload, {
          headers: { "Content-Type": "application/json" },
        });
        if (response.status === 201) {
          toast.success("Bet placed.");
          // fetchBets();
         
          onBetChange(); 
           onClose();
          // onPLChange(0);
          fetchExposure();
          disUserSummary();
        } else {
          toast.error(
            `Failed to place bet: ${response.data?.message || "Unknown error"}`
          );
        }
      } catch (error) {
        toast.error(error?.response?.data?.message || "Something went wrong.");
      }
    }
  };

  return (
    <>
      {isPlacingBet && (

        <div
          class="loading-wrap loader"
          style={{ display: "block;" }}
        >
          <ul class="loading">
            <li>
              <img src="/assets/images/loading40.gif" style={{ width: "60px" }} />
            </li>
            {/* <li>Loading...</li> */}
          </ul>
        </div>
      )}

      <dl className="bet_slip-wrap back">
        {showMessage && (
          <div className="message-wrap">
            <div className="message">
              <h4 style={{ fontSize: "15px", padding: "5px" }}>{showMessage.title}</h4>

            </div>
            <a className="close" onClick={() => setShowMessage(false)}>
              Close
            </a>
          </div>
        )}

        <ul className="btn-list">
          <li>
            <p className="dynamic-min-bet">&nbsp;</p>
            <div className="input-num">
              <a className="icon-minus" onClick={() => { }} />
              <span className="typed">{selectedOdds?.odds || ""}</span>
              <a className="icon-plus" onClick={() => { }} />
            </div>
          </li>
          <li>
            <p className="dynamic-min-bet">
              Min Bet:
              <strong>
                {matchTime?.type === "inplay"
                  ? currentLimits?.minBet ?? defaultMin
                  : currentLimits?.preMinBet ?? defaultMin}
              </strong>
            </p>
            <div className="input-num">
              <a
                className="icon-minus"
                onClick={() =>
                  setStake((prev) =>
                    String(Math.max((parseFloat(prev) || 0) - 1, 0))
                  )
                }
              />
              <span className="typed">{stake}</span>
              <a
                className="icon-plus"
                onClick={() =>
                  setStake((prev) => String((parseFloat(prev) || 0) + 1))
                }
              />
            </div>
          </li>
        </ul>

        <ul className="coin-list">
          {stakeVal?.quickStakes
            ?.filter((item) => item.active)
            ?.map((item) => (
              <li key={item._id}>
                <a
                  className="stakeInput"
                  onClick={() => handleStakeShortcut(item.value)}
                >
                  {item.value}
                </a>
              </li>
            ))}
        </ul>

        <div className="keyboard-wrap">
          <ul className="btn-tel">
            {["1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "00", "."].map(
              (val) => (
                <li key={val}>
                  <a
                    className="numberInput"
                    onClick={() => handleKeypadInput(val)}
                  >
                    {val}
                  </a>
                </li>
              )
            )}
          </ul>
          <a className="btn-delete" onClick={handleDelete} />
        </div>

        <ul className="btn-list">
          <li>
            <a className="btn cancelAll" onClick={handleCancel}>
              Cancel
            </a>
          </li>
          <li>
            <a
              className={`btn-send ${betExpired ||
                  waitingForBetterOdds ||
                  isPlacingBet ||
                  !stake ||
                  isLiveSuspended
                  ? "disable"
                  : ""
                }`}
              onClick={!isLiveSuspended ? handlePlaceBet : undefined}
            >
              {isLiveSuspended ? "Suspended" : "Place Bet"}
            </a>


          </li>
        </ul>

        <div className="bet-setting" style={{ display: "flex" }}>
          <a className="bet-check checked">Accept Any Odds</a>
        </div>
      </dl>
    </>
  );
};

export default BetSlip;