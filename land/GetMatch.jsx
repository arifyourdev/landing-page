
import React, { useEffect, useState } from "react";
import './sports.css';
import { Link, useLocation, useParams } from "react-router-dom";
import socket from "../socket/socket";
import BetSlip from "./BetSlip";
import API from "../../apis/API";
import { useAuth } from "../../context/authContext";
import { useExposure } from "../../context/ExposureContext";
import FancyBetModal from "./FancyBetModal";
import { formatMatchTime } from "../../helpers/dateUtils";

const isRunnerSuspended = (runner) => {
    return (
        runner?.GameStatus === "SUSPENDED" ||
        runner?.GameStatus === "Ball Running" ||
        runner?.s === "SUSPENDED"
    );
};

const isFancySuspended = (runner) => {
    return (
        runner?.GameStatus === "SUSPENDED" ||
        runner?.GameStatus === "Ball Running"
    );
};


const GetMatch = () => {
    const { marketid } = useParams();
    const location = useLocation();
    const queryParams = new URLSearchParams(location.search);
    const encodedData = queryParams.get('data');
    const [odds, setOdds] = useState(null);
    const [initialFetched, setInitialFetched] = useState(false);
    const [selectedOdds, setSelectedOdds] = useState(null);
    const [bookmakerData, setBookmakerData] = useState([]);
    const [profitLossMap, setProfitLossMap] = useState({});
    const [exposureMap, setExposureMap] = useState({});
    const [totalExposure, setTotalExposure] = useState(0);
    // const [plData, setPlData] = useState(null);
    const [plData, setPlData] = useState({
        oddsPL: {},
        bookmakerPL: {}
    });
    const [userBets, setUserBets] = useState([]); // <-- NEW: store fetched bets

    const handlePLChange = (plValue) => {
        setPlData(plValue);
        // fetchBets();
    };

    const resetRuntimePL = () => {
        setPlData({
            oddsPL: {},
            bookmakerPL: {},
            fancyPL: {}
        });
    };

 


    const [auth] = useAuth();

    useEffect(() => {
        if (auth?.user?.username) {
            fetchBets();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [auth]);

    let matchData = null;
    const [blinkIndexes, setBlinkIndexes] = useState({});

    if (encodedData) {
        try {
            matchData = JSON.parse(decodeURIComponent(encodedData));
        } catch (e) {
            console.error("Failed to parse match data", e);
        }
    }

    const matchId = matchData?.event?.id;
    const seriesId = matchData?.competition?.id;
    const [matchset, setMatchSet] = useState([]);
    const matchTime = formatMatchTime(matchData?.event?.openDate);

    const matchSettingList = async () => {
        try {
            if (!seriesId || !matchId) {
                console.log("Not found");
                return;
            }
            const res = await API.get(`/api/owner/match-settings`, { params: { matchId, seriesId } });
            let settings = res?.data?.data || [];
            if (!settings.length) {
                const seriesRes = await API.get(`/api/owner/match-settings`, { params: { matchId: "1", seriesId } });
                settings = seriesRes?.data?.data || [];
            }
            setMatchSet(settings);

        } catch (e) {
            console.log(e, "Not found");
        }
    };

    useEffect(() => {
        matchSettingList();
    }, []);

    const fetchBets = async () => {
        try {
            const username = auth?.user?.username;
            const res = await API.get(`/api/bet/bets?userid=${username}`);
            const bets = res?.data?.data || [];
            setUserBets(bets); // store for BetSlip merging
            if (bets.length > 0) {
                await fetchMatchesAndCalcPL(bets);
            } else {
                setProfitLossMap({});
                setExposureMap({});
                setTotalExposure(0);
            }
        } catch (err) {
            console.error(err);
        }
    };

    const fetchMatchesAndCalcPL = async (bets) => {
        try {
            const matchIdLocal = matchData?.event?.id;
            const teams = matchData?.runners?.map(r => r.runnerName) || [];
            const tempMap = {
                [matchIdLocal]: {
                    matchName: matchData?.event?.name,
                    sportName: matchData?.eventType?.name || "Unknown Sport",
                    teams
                }
            };
            const matchesPayload = {};
            let totalExposureValue = 0;
            bets.forEach(bet => {
                const betMatchId = bet.seriesMatchId?.match_id || bet.match_id;
                if (!betMatchId) return;

                const matchInfo = tempMap[betMatchId];
                if (!matchInfo) return;

                if (!matchesPayload[betMatchId]) {
                    matchesPayload[betMatchId] = {
                        matchId: betMatchId,
                        matchName: matchInfo.matchName,
                        sportName: matchInfo.sportName,
                        teams: matchInfo.teams,
                        oddsBets: [],
                        bookmakerBets: [],
                        fancyBets: []
                    };
                }
                let exposureForThisBet = 0;
                if (bet.bet_category?.toLowerCase() === "odds") {
                    if (bet.type === "back") {
                        exposureForThisBet = bet.stake;
                    } else if (bet.type === "lay") {
                        exposureForThisBet = bet.stake * ((bet.odds || bet.price) - 1);
                    }
                } else if (bet.bet_category?.toLowerCase() === "bookmaker") {
                    if (bet.type === "back") {
                        exposureForThisBet = bet.stake;
                    } else if (bet.type === "lay") {
                        exposureForThisBet = bet.stake * ((bet.odds || bet.price) - 1);
                    }
                } else if (bet.bet_category?.toLowerCase() === "fancy") {
                    exposureForThisBet = bet.stake;
                }
                totalExposureValue += exposureForThisBet;

                if (bet.bet_category?.toLowerCase() === "odds") {
                    matchesPayload[betMatchId].oddsBets.push({
                        type: bet.type,
                        team: bet.team_selected,
                        stake: bet.stake,
                        odds: bet.odds
                    });
                } else if (bet.bet_category?.toLowerCase() === "bookmaker") {
                    matchesPayload[betMatchId].bookmakerBets.push({
                        type: bet.type,
                        team: bet.team_selected,
                        stake: bet.stake,
                        price: bet.odds
                    });
                } else if (bet.bet_category?.toLowerCase() === "fancy") {
                    matchesPayload[betMatchId].fancyBets.push({
                        name: bet.team_selected,
                        type: bet.type,
                        stake: bet.stake,
                        rate: bet.odds,
                        score: bet.rate,
                        conditionMet: bet.type === "yes" ? true : false
                    });
                }
            });
            const payload = { matches: Object.values(matchesPayload) };
            const calcRes = await API.post(`/api/bet/calc-all`, payload);
            const calcData = calcRes?.data || {};
            const plMap = {};
            const exposureMap = {};

            if (calcData.matchResults) {
                Object.entries(calcData.matchResults).forEach(([match_id, matchResult]) => {
                    if (matchResult.oddsPL) {
                        Object.entries(matchResult.oddsPL).forEach(([teamName, pl]) => {
                            plMap[`odds_${match_id}_${teamName}`] = pl;
                        });
                    }
                    if (matchResult.bookmakerPL) {
                        Object.entries(matchResult.bookmakerPL).forEach(([teamName, pl]) => {
                            plMap[`bookmaker_${match_id}_${teamName}`] = pl;
                        });
                    }
                    if (matchResult.fancyPL) {
                        Object.entries(matchResult.fancyPL).forEach(([fancyName, pl]) => {
                            plMap[`fancy_${match_id}_${fancyName}`] = pl;
                        });
                    }
                });
            }
            setProfitLossMap(plMap);
            setExposureMap(exposureMap);
            setTotalExposure(totalExposureValue);
        } catch (err) {
            console.error("Error calculating P/L:", err);
        }
    };

    //Fetch fast initial odds
    useEffect(() => {
        const fetchInitialOdds = async () => {
            if (!marketid) return;
            try {
                const res = await API.get(`/api/proxy/odds?marketid=${marketid}`);
                const data = await res.data;
                if (data?.length && !initialFetched) {
                    setOdds(data);
                    setInitialFetched(true);
                }
            } catch (err) {
                console.error("Failed to fetch initial odds", err);
            }
        };
        fetchInitialOdds();
    }, [marketid, initialFetched]);

    // Handle socket odds updates
    useEffect(() => {
        if (!marketid) return;
        socket.emit("subscribe_market", marketid);
        const handleOddsUpdate = ({ marketId, data }) => {
            if (marketId !== marketid || !data?.length) return;

            const newRunners = data[0]?.runners || [];
            const oldRunners = odds?.[0]?.runners || [];
            const blinkMap = {};
            newRunners.forEach((runner, index) => {
                const oldRunner = oldRunners[index];
                if (!oldRunner) return;
                const newBack = runner.ex?.availableToBack?.[1];
                const oldBack = oldRunner.ex?.availableToBack?.[1];
                const newLay = runner.ex?.availableToLay?.[1];
                const oldLay = oldRunner.ex?.availableToLay?.[1];

                if (newBack && oldBack && (newBack.price !== oldBack.price || newBack.size !== oldBack.size)) {
                    blinkMap[index] = 'back';
                }

                if (newLay && oldLay && (newLay.price !== oldLay.price || newLay.size !== oldLay.size)) {
                    blinkMap[index] = 'lay';
                }
            });

            if (Object.keys(blinkMap).length) {
                setBlinkIndexes(blinkMap);
                setTimeout(() => setBlinkIndexes({}), 300); // Reset after animation
            }
            setOdds(data);
        };

        socket.on("odds_update", handleOddsUpdate);
        return () => {
            socket.emit("unsubscribe_market", marketid);
            socket.off("odds_update", handleOddsUpdate);
        };
    }, [marketid, odds]);


    const runners = odds?.[0]?.runners?.length ? odds[0].runners : matchData?.runners || [];
    // const handleOddsClick = (oddsVal, size, type, index, runnerName, selectionId, bet_category, marketType) => {
    //     setSelectedOdds({ odds: oddsVal, size, type, index, runnerName, selectionId, bet_category, marketType });
    // };
    const handleOddsClick = (
        oddsVal,
        size,
        type,
        index,
        runnerName,
        selectionId,
        bet_category,
        marketType,
        runner // 👈 pass runner object
    ) => {
        const suspendedAtClick = isRunnerSuspended(runner);

        setSelectedOdds({
            odds: oddsVal,
            size,
            type,
            index,
            runnerName,
            selectionId,
            bet_category,
            marketType,
            suspendedAtClick, // 🔥 SNAPSHOT
        });
    };


    // BookMaker
    useEffect(() => {
        if (!matchData?.event?.id) return;
        const fetchInitialBM = async () => {
            try {
                const res = await API.get(`/api/proxy/bm?id=${matchData.event.id}`);
                if (res?.data) {
                    setBookmakerData(res.data);
                }
            } catch (err) {
                console.error("Failed to fetch initial bookmaker data", err);
            }
        };

        fetchInitialBM(); // fetch fast like odds
        socket.emit("subscribe_bm", matchData?.event?.id);
        const handleBMUpdate = ({ id, data }) => {
            if (id !== matchData?.event?.id) return;
            setBookmakerData(data);
        };
        socket.on("bm_update", handleBMUpdate);
        return () => {
            socket.emit("unsubscribe_bm", matchData?.event?.id);
            socket.off("bm_update", handleBMUpdate);
        };
    }, [matchData?.event?.id]);

    const [fancyData, setFancyData] = useState([]);
    const [openFancyIndex, setOpenFancyIndex] = useState(null);
    const openFancyLimit = (index) => { setOpenFancyIndex(index); };
    const closeFancyLimit = () => { setOpenFancyIndex(null); };

    useEffect(() => {
        if (!matchData?.event?.id) return;

        const fetchInitialFancy = async () => {
            try {
                const res = await API.get(`/api/proxy/fancy?id=${matchData.event.id}`);
                if (res?.data) {
                    setFancyData(res.data);
                }
            } catch (err) {
                console.error("Failed to fetch initial fancy data", err);
            }
        };

        fetchInitialFancy();
        socket.emit("subscribe_fancy", matchData?.event?.id);
        const handleFancyUpdate = ({ id, data }) => {
            if (id !== matchData?.event?.id) return;
            setFancyData(data || []);
        };

        socket.on("fancy_update", handleFancyUpdate);
        return () => {
            socket.emit("unsubscribe_fancy", matchData?.event?.id);
            socket.off("fancy_update", handleFancyUpdate);
        };
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [matchData?.event?.id]);

    const [showFancyModal, setShowFancyModal] = useState(false);
    const [selectedFancy, setSelectedFancy] = useState(null);
    const handleOpenFancyModal = (runner, matchName) => {
        setSelectedFancy({ runnerName: runner.RunnerName, matchName });
        setShowFancyModal(true);
    };
    return (
        <div className="mian-wrap">
            <div className="market-type ps ps--theme_default">
                <ul>
                    <li style={{ display: "none" }}><a href="#"></a></li>
                    <li style={{ display: "none" }}><a href="#">All<span className="icon-arrow_down"></span></a></li>
                    <li className="select"><a href="">Match Odds</a></li>
                </ul>
            </div>
            <div className="bets-wrap asiahadicap disabled">
                <div>
                    <dl className="bets-selections-head">
                        <dt>
                            <Link className="a-depth" to="#">Markets Depth</Link>
                            <p>
                                <span>Matched</span>
                                {odds?.[0]?.totalMatched && (
                                    <strong id="totalMatched">IR {Number(odds[0].totalMatched).toLocaleString()}</strong>
                                )}
                            </p>
                        </dt>
                        <dd className="mode-land"></dd>
                        <dd className="mode-land"></dd>
                        <dd>Back</dd>
                        <dd>Lay</dd>
                        <dd className="mode-land"></dd>
                        <dd className="mode-land"></dd>
                    </dl>
                    {runners.length > 0 ? (
                        runners.map((runner, index) => {
                            // const runnerName = matchData?.runners?.[index]?.runnerName || runner?.runnerName;
                            // const matchName = matchData?.event?.name;
                            // const oddsKey = `odds_${matchName}_${runnerName}`;
                            // const oddsPL = profitLossMap[oddsKey];
                            // const runtimePL = plData?.oddsPL?.[runnerName];
                            // const totalPL = runtimePL !== undefined ? runtimePL : oddsPL;
                            const runnerName = matchData?.runners?.[index]?.runnerName || runner?.runnerName;
                            const matchName = matchData?.event?.name;
                            const oddsKey = `odds_${matchName}_${runnerName}`;
                            const serverPL = profitLossMap[oddsKey];      // ❌ no default 0
                            const runtimePL = plData?.oddsPL?.[runnerName];
                            const hasRuntime = runtimePL !== undefined;
                            const hasServer = serverPL !== undefined;
                            const totalPL = hasRuntime ? runtimePL : serverPL;

                            return (
                                <React.Fragment key={index}>
                                    <dl className="bets-selections" style={{ display: "flex" }}>
                                        <dt>
                                            <h4>{runnerName || "Loading..."}</h4>
                                            <ul>
                                                {(hasRuntime || hasServer) && (
                                                    <li
                                                        className={
                                                            totalPL > 0 ? "to-win" : totalPL < 0 ? "to-lose" : "no-profit-loss"
                                                        }
                                                        style={{
                                                            color: totalPL > 0 ? "green" : totalPL < 0 ? "red" : "#d50f0f",
                                                        }}
                                                    >
                                                        {totalPL.toFixed(2)}
                                                    </li>
                                                )}

                                            </ul>
                                        </dt>

                                        {/* odds buttons */}
                                        <dd>
                                            <Link
                                                className={`back-1 ${selectedOdds?.type === "back" && selectedOdds?.index === index && selectedOdds?.marketType === "odds" ? "select" : ""} ${blinkIndexes[index] === 'back' ? "blink-back" : ""}`}
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    const b = runner?.ex?.availableToBack?.[0];
                                                    if (!b) return;
                                                    handleOddsClick(
                                                        b.price,
                                                        b.size,
                                                        "back",
                                                        index,
                                                        runnerName,
                                                        matchData?.runners?.[index]?.selectionId,
                                                        "odds",
                                                        "odds",
                                                        runner
                                                    );
                                                }}
                                            >
                                                {runner?.ex?.availableToBack?.[0]?.price || "-"}
                                                <span> {runner?.ex?.availableToBack?.[0]?.size || ""}</span>
                                            </Link>
                                        </dd>

                                        <dd>
                                            <Link
                                                className={`lay-1 ${selectedOdds?.type === "lay" && selectedOdds?.index === index && selectedOdds?.marketType === "odds" ? "select" : ""} ${blinkIndexes[index] === 'lay' ? "blink-lay" : ""}`}
                                                onClick={(e) => {
                                                    e.preventDefault();
                                                    const l = runner?.ex?.availableToLay?.[0];
                                                    if (!l) return;
                                                    handleOddsClick(
                                                        l.price,
                                                        l.size,
                                                        "lay",
                                                        index,
                                                        runnerName,
                                                        matchData?.runners?.[index]?.selectionId,
                                                        "odds",
                                                        "odds",
                                                        runner
                                                    );
                                                }}
                                            >
                                                {runner?.ex?.availableToLay?.[0]?.price || "-"}
                                                <span> {runner?.ex?.availableToLay?.[0]?.size || ""}</span>
                                            </Link>
                                        </dd>
                                    </dl>

                                    {selectedOdds && selectedOdds.index === index && selectedOdds.marketType === "odds" && (
                                        <BetSlip
                                            selectedOdds={selectedOdds}
                                            onClose={() => {
                                                resetRuntimePL();
                                                setSelectedOdds(null);
                                            }}
                                            onBetChange={() => {
                                                fetchBets();
                                                resetRuntimePL();
                                            }}
                                            matchId={matchData?.event?.id}
                                            seriesId={matchData?.competition?.id}
                                            team_selected={selectedOdds?.runnerName}
                                            selectionId={selectedOdds?.selectionId}
                                            bet_category="odds"
                                            // fetchBets={fetchBets}
                                            matchName={matchData?.event?.name}
                                            onPLChange={handlePLChange}
                                            matchRunners={matchData?.runners}
                                            matchSetting={matchset}
                                            matchTime={matchTime}
                                            plData={plData}
                                            totalPL={totalPL}
                                            userBets={userBets}
                                        />
                                    )}

                                </React.Fragment>
                            );
                        })
                    ) : (
                        <p>{matchData?.runners ? "Waiting for live odds..." : "Loading match..."}</p>
                    )}
                </div>

                {/* Book Maker */}
                <div>
                    <div className="bets-bookmaker">
                        <h4>
                            <a className="pin-off" href="#">Pin to Multi Markets</a>
                            <span>Bookmaker Market</span>
                            <p>| Zero Commission</p>
                        </h4>
                    </div>

                    <div className="bets-wrap bets-bookmaker" style={{ display: "block" }}>
                        <h5>
                            <span>Bookmaker</span>
                            <button style={{ border: "none" }} onClick={() => openFancyLimit(`01`)} className="btn-fancy_info"> fancybet info </button>

                            <div className="fancy_info-popup" style={{ display: openFancyIndex === `01` ? "flex" : "none" }}>
                                <dl>
                                    <dt>Min / Max</dt>
                                    {matchTime?.type === "inplay" ? (
                                        <>
                                            <dd>{matchset[0]?.limits?.autoOdds?.minBet ?? 1} / {matchset[0]?.limits?.autoOdds?.maxBet ?? 100}</dd>
                                        </>
                                    ) : (
                                        <> <dd>{matchset[0]?.limits?.autoOdds?.preMinBet ?? 1} / {matchset[0]?.limits?.autoOdds?.preMaxBet ?? 100}</dd></>
                                    )}

                                </dl>
                                <button style={{ border: "none" }} className="close" onClick={closeFancyLimit}>Close</button>
                            </div>

                        </h5>

                        <dl className="bets-selections-head">
                            <dt></dt>
                            <dd className="mode-land"></dd>
                            <dd className="mode-land"></dd>
                            <dd>Back</dd>
                            <dd>Lay</dd>
                            <dd className="mode-land"></dd>
                            <dd className="mode-land"></dd>
                        </dl>

                        {bookmakerData.map((runner, index) => {
                            const matchName = matchData?.event?.name;
                            const runnerName = runner.nat;
                            const bookmakerKey = `bookmaker_${matchName}_${runnerName}`;
                            // const serverPL = profitLossMap[bookmakerKey] ?? 0;
                            // const runtimePL = plData?.bookmakerPL?.[runnerName];

                            // const totalPL = runtimePL !== undefined ? runtimePL : serverPL;
                            const runtimePL = plData?.bookmakerPL?.[runnerName];
                            const serverPL = profitLossMap[bookmakerKey];

                            const hasRuntime = runtimePL !== undefined;
                            const hasServer = serverPL !== undefined;

                            const totalPL = hasRuntime ? runtimePL : serverPL;


                            return (
                                <React.Fragment key={index}>
                                    <dl className="bets-selections">
                                        <dt>
                                            <h4>{runnerName}</h4>
                                            <ul>
                                                {/* {totalPL < 0 && (
                                                    <li className="to-lose" style={{ color: "red" }}>
                                                        {totalPL.toFixed(2)}
                                                    </li>
                                                )}
                                                {totalPL > 0 && (
                                                    <li className="to-win" style={{ color: "green" }}>
                                                        {totalPL.toFixed(2)}
                                                    </li>
                                                )} */}
                                                {(hasRuntime || hasServer) && (
                                                    <li
                                                        className={
                                                            totalPL > 0 ? "to-win" : totalPL < 0 ? "to-lose" : "no-profit-loss"
                                                        }
                                                        style={{
                                                            color: totalPL > 0 ? "green" : totalPL < 0 ? "red" : "#d40d0d",
                                                        }}
                                                    >
                                                        {totalPL.toFixed(2)}
                                                    </li>
                                                )}

                                            </ul>
                                        </dt>

                                        {/* Suspend Message */}
                                        {/* {runner.s === "SUSPENDED" && (
                                            <dd className="suspend-fancy" style={{ zIndex: 10 }}>
                                                <p>Suspend</p>
                                            </dd>
                                        )} */}
                                        {isRunnerSuspended(runner) &&
                                            !selectedOdds?.suspendedAtClick && (
                                                <dd className="suspend-fancy" style={{ zIndex: 10 }}>
                                                    <p>Suspend</p>
                                                </dd>
                                            )}


                                        {/* Back & Lay odds */}
                                        <dd className="backlay_box">
                                            <dl className="back-gradient">
                                                <dd className={runner.b1s === "True" ? "" : "mode-land"}>
                                                    {/* Back Odds */}
                                                    <Link
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            if (!runner.b1) return;
                                                            handleOddsClick(
                                                                runner.b1,                // oddsVal
                                                                10,                     // size (dummy for bookmaker)
                                                                "back",                   // type
                                                                index,                    // index
                                                                runnerName,               // runnerName
                                                                "12345",                  // selectionId (not needed here)
                                                                "bookmaker",              // bet_category
                                                                "bookmaker",               // marketType
                                                                runner
                                                            );
                                                        }}
                                                        className={`back-1 ${selectedOdds?.type === "back" && selectedOdds?.index === index && selectedOdds?.marketType === "bookmaker" ? "select" : ""}`}
                                                    >
                                                        {runner.b1 || "-"}
                                                    </Link>
                                                </dd>
                                            </dl>

                                            <dl className="lay-gradient">
                                                <dd className={runner.l1s === "True" ? "" : "mode-land"}>
                                                    {/* Lay Odds */}
                                                    <Link
                                                        onClick={(e) => {
                                                            e.preventDefault();
                                                            if (!runner.l1) return;
                                                            handleOddsClick(
                                                                runner.l1,                // oddsVal
                                                                10,                       // size
                                                                "lay",                    // type
                                                                index,
                                                                runnerName,
                                                                "12345",
                                                                "bookmaker",
                                                                "bookmaker",
                                                                runner
                                                            );
                                                        }}
                                                        className={`lay-1 ${selectedOdds?.type === "lay" && selectedOdds?.index === index && selectedOdds?.marketType === "bookmaker" ? "select" : ""}`}
                                                    >
                                                        {runner.l1 || "-"}
                                                    </Link>
                                                </dd>
                                            </dl>
                                        </dd>
                                    </dl>
                                    {selectedOdds && selectedOdds.index === index && selectedOdds.marketType === "bookmaker" && (

                                        <BetSlip
                                            selectedOdds={selectedOdds}
                                            onClose={() => {
                                                resetRuntimePL();
                                                setSelectedOdds(null);
                                            }}
                                            onBetChange={() => {
                                                fetchBets();       // 🔥 refresh from server
                                                resetRuntimePL();  // 🔥 clear preview PL
                                            }}
                                            matchId={matchData?.event?.id}
                                            seriesId={matchData?.competition?.id}
                                            team_selected={selectedOdds?.runnerName}
                                            bet_category="bookmaker"
                                            matchName={matchData?.event?.name}
                                            onPLChange={setPlData}
                                            matchRunners={matchData?.runners}
                                            matchSetting={matchset}
                                            matchTime={matchTime}
                                            plData={plData}
                                            userBets={userBets}
                                        />
                                    )}
                                </React.Fragment>
                            );
                        })}

                    </div>
                </div>
                {/* Fancy */}
                <div>
                    <div className="fancy_bet-head">
                        <h4 className="in-play">
                            <a className="pin-off" href="#">
                                Pin to Muilti Markets
                            </a>
                            <span>
                                <pre>in-play</pre>Fancy Bet
                            </span>
                            <a className="btn-head_rules" >
                                Rules
                            </a>
                        </h4>
                        <a className="other-tab">
                            <span className="tag-new">New</span>
                            Premium Cricket
                        </a>
                    </div>
                    <div
                        className="fancy_bet_tab-wrap ps ps--theme_default ps--active-x" >
                        <ul className="special_bets-tab">
                            <li className="select">
                                <a fancybettabtype={1}>All</a>
                            </li>
                            <li className="">
                                <a fancybettabtype={2}>Fancy</a>
                            </li>
                            <li>
                                <a fancybettabtype={6}>Ball by Ball</a>
                            </li>
                            <li className="">
                                <a fancybettabtype={3}>Khadda</a>
                            </li>
                            <li className="">
                                <a fancybettabtype={4}>Lottery</a>
                            </li>
                            <li className="">
                                <a fancybettabtype={5}>Odd/Even</a>
                            </li>
                        </ul>
                        <div
                            className="ps__scrollbar-x-rail"
                            style={{ width: 375, left: 0, bottom: 0 }}
                        >
                            <div
                                className="ps__scrollbar-x"
                                tabIndex={0}
                                style={{ left: 0, width: 368 }}
                            />
                        </div>
                        <div className="ps__scrollbar-y-rail" style={{ top: 0, right: 0 }}>
                            <div
                                className="ps__scrollbar-y"
                                tabIndex={0}
                                style={{ top: 0, height: 0 }}
                            />
                        </div>
                    </div>
                    <div className="bets-wrap fancy-bet">
                        <dl className="bets-selections-head">
                            <dt />
                            <dd className="mode-land" />
                            <dd className="mode-land" />
                            <dd>No</dd>
                            <dd>Yes</dd>
                            <dd className="mode-land" />
                            <dd className="mode-land" />
                        </dl>
                    </div>
                    <div>
                        {fancyData.map((runner, index) => {
                            const matchNameLocal = matchData?.event?.name;
                            const runnerName = runner.RunnerName;
                            const fancyKey = `fancy_${matchNameLocal}_${runnerName}`;
                            const fancyPL = profitLossMap[fancyKey] ?? 0;
                            const runtimePL = plData?.fancyPL?.[runnerName] ?? 0; // Runtime P&L
                            //const totalPLLocal = fancyPL + runtimePL;
                            console.log(runtimePL)
                            return (
                                <div key={runner.SelectionId} className="bets-wrap fancy-bet" style={{ display: "block" }}>
                                    <h5>
                                        <span>{runner?.RunnerName}</span>
                                        <button style={{ border: "none" }} onClick={() => openFancyLimit(index)} className="btn-fancy_info"> fancybet info </button>

                                        <div className="fancy_info-popup" style={{ display: openFancyIndex === index ? "flex" : "none" }}>
                                            <dl>
                                                <dt>Min / Max</dt>
                                                {matchTime?.type === "inplay" ? (
                                                    <>
                                                        <dd>{matchset[0]?.limits?.fancy?.minBet ?? 1} / {matchset[0]?.limits?.fancy?.maxBet ?? 100}</dd>
                                                    </>
                                                ) : (
                                                    <> <dd>{matchset[0]?.limits?.fancy?.preMinBet ?? 1} / {matchset[0]?.limits?.fancy?.preMaxBet ?? 100}</dd></>
                                                )}
                                            </dl>
                                            <button style={{ border: "none" }} className="close" onClick={closeFancyLimit}>Close</button>
                                        </div>
                                    </h5>

                                    <dl className="bets-selections">
                                        <dt className="line_market-selection">
                                            <dl className="tips">
                                                <dt>
                                                    {fancyPL > 0 && (
                                                        <span className="lose" style={{ color: "red" }}>({fancyPL.toFixed(2)})</span>
                                                    )}
                                                    {selectedOdds?.index === index &&
                                                        selectedOdds?.marketType === "fancy" &&
                                                        runtimePL !== 0 && (
                                                            <span
                                                                className="to-lose"
                                                                style={{ color: "red", marginLeft: "5px" }}
                                                            >
                                                                ({runtimePL.toFixed(2)})
                                                            </span>
                                                        )}
                                                </dt>
                                            </dl>

                                            {fancyPL !== 0 && (
                                                <Link className="btn-book" onClick={(e) => { e.preventDefault(); handleOpenFancyModal(runner, matchNameLocal); }}>
                                                    Book
                                                </Link>
                                            )}
                                        </dt>

                                        {/* {runner?.GameStatus === "SUSPENDED" || runner?.GameStatus === "Ball Running" ? ( */}
                                        {isFancySuspended(runner) &&
                                            !(
                                                selectedOdds &&
                                                selectedOdds.marketType === "fancy" &&
                                                selectedOdds.index === index &&
                                                selectedOdds.suspendedAtClick === false
                                            ) ? (
                                            <>
                                                <dd id="suspend" className="suspend-fancy">
                                                    <p id="info">
                                                        {runner?.GameStatus === "Ball Running" ? "Ball Running" : "Suspend"}
                                                    </p>
                                                </dd>
                                                <dd></dd>
                                                <dd></dd>
                                            </>
                                        ) : (
                                            <>
                                                <dd>
                                                    <Link to="#" className={`lay-1 ${selectedOdds?.type === "no" && selectedOdds?.index === index && selectedOdds?.marketType === "fancy" ? "select" : ""}`} onClick={(e) => {
                                                        e.preventDefault();
                                                        if (!runner.LayPrice1) return;
                                                        handleOddsClick(
                                                            runner.LayPrice1,
                                                            runner.LaySize1,
                                                            "no",
                                                            index,
                                                            runner.RunnerName,
                                                            runner.SelectionId,
                                                            "fancy",
                                                            "fancy",
                                                            runner
                                                        );
                                                    }}>
                                                        {runner?.LayPrice1 || "-"}
                                                        <span>{runner?.LaySize1}</span>
                                                    </Link>
                                                </dd>

                                                <dd>
                                                    <Link to="#" className={`back-1 ${selectedOdds?.type === "yes" && selectedOdds?.index === index && selectedOdds?.marketType === "fancy" ? "select" : ""}`} onClick={(e) => {
                                                        e.preventDefault();
                                                        if (!runner.BackPrice1) return;
                                                        handleOddsClick(
                                                            runner.BackPrice1,
                                                            runner.BackSize1,
                                                            "yes",
                                                            index,
                                                            runner.RunnerName,
                                                            runner.SelectionId,
                                                            "fancy",
                                                            "fancy",
                                                            runner
                                                        );
                                                    }}>
                                                        {runner?.BackPrice1 || "-"}
                                                        <span>{runner?.BackSize1}</span>
                                                    </Link>
                                                </dd>
                                            </>
                                        )}
                                    </dl>

                                    {selectedOdds && selectedOdds.index === index && selectedOdds.marketType === "fancy" && (
                                        <BetSlip
                                            selectedOdds={selectedOdds}
                                            // onClose={() => setSelectedOdds(null)}
                                              onClose={() => {
                                                resetRuntimePL();
                                                setSelectedOdds(null);
                                            }}
                                            onBetChange={() => {
                                                fetchBets();
                                                resetRuntimePL();
                                            }}
                                            matchId={matchData?.event?.id}
                                            seriesId={matchData?.competition?.id}
                                            team_selected={runner?.RunnerName}
                                            name={runner?.RunnerName}
                                            selectionId={runner?.SelectionId}
                                            bet_category="fancy"
                                            fetchBets={fetchBets}
                                            matchName={matchData?.event?.name}
                                            onPLChange={handlePLChange}
                                            matchRunners={matchData?.runners}
                                            matchSetting={matchset}
                                            matchTime={matchTime}
                                            latestRunners={runners}
                                            userBets={userBets} // pass DB bets so BetSlip can merge
                                            setPlData={setPlData}
                                        />
                                    )}
                                </div>
                            );
                        })}

                        <FancyBetModal isOpen={showFancyModal} onClose={() => setShowFancyModal(false)} selectedFancy={selectedFancy} user={auth?.user} />
                    </div>
                </div>
            </div>
        </div>
    );
};

export default GetMatch;